// Session-owned MCP endpoints for Pi runtimes. Native MCP has no env/headers/SSE
// fields; the bundled pi-mcp client keeps those details in this process only.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import path from "node:path";

export async function connectMcpClient(packageRoot, server, cwd) {
  const require = createRequire(path.join(packageRoot, "package.json"));
  // pi-mcp exposes an import-only entry. Resolve its installation directories
  // rather than asking createRequire for a CommonJS export it does not have.
  const entry = require.resolve
    .paths("@earendil-works/pi-mcp")
    .map((root) => path.join(root, "@earendil-works/pi-mcp/dist/index.js"))
    .find(existsSync);
  if (!entry) throw new Error("Pi 缺少 MCP 运行时");
  const sdk = await import(pathToFileURL(entry).href);
  const pairs = (items) =>
    Object.fromEntries((items || []).map(({ name, value }) => [name, value]));
  const client = new sdk.McpClient({
    name: "lumo-pi-mcp",
    version: "1",
    connectTimeoutMs: 15000,
    requestTimeoutMs: 120000,
    roots: [{ uri: pathToFileURL(cwd).href, name: "workspace" }],
  });
  let transport;
  if (server.command)
    transport = new sdk.StdioTransport({
      command: server.command,
      args: server.args || [],
      cwd,
      env: pairs(server.env),
      inheritEnv: true,
    });
  else if (server.type === "sse") transport = new LegacySse(server.url, pairs(server.headers));
  else
    transport = new sdk.StreamableHttpTransport({
      url: server.url,
      headers: pairs(server.headers),
    });
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

export class McpProxy {
  constructor({ packageRoot, authorize, connectClient = connectMcpClient }) {
    Object.assign(this, { packageRoot, authorize, connectClient });
    this.routes = new Map();
    this.calls = new Map();
  }
  async open(servers, cwd) {
    try {
      const names = new Set();
      const aliases = new Set();
      for (const server of servers) {
        if (typeof server.name !== "string" || !server.name.trim() || names.has(server.name))
          throw new Error("MCP 服务名称无效或重复");
        names.add(server.name);
        const alias = server.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 30) || "mcp";
        let safe = alias;
        let index = 2;
        while (aliases.has(safe)) {
          safe = `${alias.slice(0, Math.max(1, 30 - String(index).length - 1))}_${index++}`;
        }
        aliases.add(safe);
        try {
          const client = await this.connectClient(this.packageRoot, server, cwd);
          const route = { name: safe, originalName: server.name, client, tools: [] };
          this.routes.set("/" + randomUUID() + randomUUID() + "/mcp", route);
          route.tools = await client.listTools();
        } catch {
          throw Object.assign(new Error(`无法连接 MCP ${server.name}，请检查命令、地址与授权。`), {
            mcpServer: server.name,
          });
        }
      }
      this.http = createServer((req, res) => void this.handle(req, res));
      await new Promise((resolve, reject) => {
        this.http.once("error", reject);
        this.http.listen(0, "127.0.0.1", resolve);
      });
      const origin = `http://127.0.0.1:${this.http.address().port}`;
      return [...this.routes].map(([route, { name }]) => ({ name, url: origin + route }));
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async handle(req, res) {
    const route = this.routes.get(req.url);
    if (!route || req.headers.origin || req.method !== "POST") {
      res.writeHead(route ? 405 : 404).end();
      return;
    }
    let packet;
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error("MCP 请求过大");
        chunks.push(chunk);
      }
      packet = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const key = (id) => req.url + JSON.stringify(id);
      if (packet.method === "notifications/cancelled")
        this.calls.get(key(packet.params?.requestId))?.abort();
      if (packet.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      this.calls.set(key(packet.id), controller);
      let result;
      switch (packet.method) {
        case "initialize":
          result = {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "lumo-pi-mcp", version: "1" },
            instructions: route.client.instructions || "",
          };
          break;
        case "tools/list":
          result = { tools: route.tools };
          break;
        case "tools/call": {
          const tool = route.tools.find((tool) => tool.name === packet.params?.name);
          if (!tool) throw new Error("未知 MCP 工具");
          await this.authorize(
            route.originalName || route.name,
            tool,
            packet.params.arguments || {},
            controller.signal,
          );
          controller.signal.throwIfAborted();
          result = await route.client.callTool(tool.name, packet.params.arguments || {}, {
            signal: controller.signal,
          });
          break;
        }
        case "ping":
          result = {};
          break;
        default:
          throw new Error("Pi MCP 转接不支持此方法");
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: packet.id, result }));
    } catch {
      if (!res.destroyed)
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: packet?.id ?? null,
            error: { code: -32000, message: "MCP 调用未获授权、已取消或执行失败。" },
          }),
        );
    } finally {
      if (packet?.id !== undefined) this.calls.delete(req.url + JSON.stringify(packet.id));
    }
  }
  async close() {
    for (const controller of this.calls.values()) controller.abort();
    this.calls.clear();
    this.http?.closeAllConnections();
    if (this.http?.listening) await new Promise((resolve) => this.http.close(resolve));
    await Promise.allSettled([...this.routes.values()].map(({ client }) => client.close()));
    this.routes.clear();
  }
}

// Legacy SSE is absent from pi-mcp. Keep framing here; request correlation,
// initialization, timeouts and cancellation still belong to its McpClient.
class LegacySse {
  constructor(url, headers) {
    Object.assign(this, { url, headers });
    this.listeners = { message: new Set(), error: new Set(), close: new Set() };
    this.controller = new AbortController();
  }
  onMessage(fn) {
    this.listeners.message.add(fn);
    return () => this.listeners.message.delete(fn);
  }
  onError(fn) {
    this.listeners.error.add(fn);
    return () => this.listeners.error.delete(fn);
  }
  onClose(fn) {
    this.listeners.close.add(fn);
    return () => this.listeners.close.delete(fn);
  }
  emit(kind, value) {
    for (const fn of this.listeners[kind]) fn(value);
  }
  async start() {
    const response = await fetch(this.url, {
      headers: { ...this.headers, Accept: "text/event-stream" },
      redirect: "error",
      signal: this.controller.signal,
    });
    if (!response.ok || !response.body) throw new Error("MCP SSE 连接失败");
    let resolve, reject;
    const ready = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const timer = setTimeout(() => {
      reject(new Error("MCP SSE 连接超时"));
      this.controller.abort();
    }, 15000);
    this.reading = (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of response.body) {
        buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
        if (buffer.length > 8 * 1024 * 1024) throw new Error("MCP SSE 消息过大");
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const lines = buffer.slice(0, end).split("\n");
          buffer = buffer.slice(end + 2);
          const event = lines
            .find((line) => line.startsWith("event:"))
            ?.slice(6)
            .trim();
          const data = lines
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (event === "endpoint") {
            const endpoint = new URL(data, this.url);
            if (endpoint.origin !== new URL(this.url).origin) throw new Error("MCP SSE 地址无效");
            this.endpoint = endpoint.href;
            clearTimeout(timer);
            resolve();
          } else if (data && (!event || event === "message"))
            this.emit("message", JSON.parse(data));
        }
      }
    })()
      .catch((error) => {
        reject(error);
        if (!this.controller.signal.aborted) this.emit("error", error);
      })
      .finally(() => {
        clearTimeout(timer);
        reject(new Error("MCP SSE 已关闭"));
        this.emit("close");
      });
    await ready;
  }
  async send(message, options = {}) {
    const response = await fetch(this.endpoint, {
      method: "POST",
      redirect: "error",
      headers: { ...this.headers, "Content-Type": "application/json" },
      body: JSON.stringify(message),
      signal: options.signal
        ? AbortSignal.any([this.controller.signal, options.signal])
        : this.controller.signal,
    });
    if (!response.ok) throw new Error("MCP SSE 请求失败");
    await response.body?.cancel();
  }
  async close() {
    this.controller.abort();
    await this.reading;
  }
}
