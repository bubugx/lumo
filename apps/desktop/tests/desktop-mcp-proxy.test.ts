import { afterEach, expect, it, vi } from "vitest";
import { McpProxy } from "../src-tauri/src/desktop_agents/scripts/mcp-proxy.mjs";

const leases: McpProxy[] = [];
afterEach(async () => {
  for (const lease of leases.splice(0)) await lease.close();
});

type Authorize = (
  server: string,
  tool: unknown,
  input: unknown,
  signal: AbortSignal,
) => Promise<void>;
async function fixture(authorize = vi.fn<Authorize>(async () => {})) {
  const clients: any[] = [];
  const connectClient = vi.fn(async (_root, server, cwd) => {
    const client = {
      listTools: vi.fn(async () => [{ name: "read_nonce", inputSchema: { type: "object" } }]),
      callTool: vi.fn(async () => ({ content: [{ type: "text", text: "nonce:" + server.name }] })),
      close: vi.fn(),
      instructions: "read-only",
    };
    clients.push({ client, server, cwd });
    return client;
  });
  const lease = new McpProxy({ packageRoot: "/native", authorize, connectClient });
  leases.push(lease);
  const servers = await lease.open(
    [
      {
        name: "one",
        command: "node",
        args: ["a file.mjs"],
        env: [{ name: "TOKEN", value: "private" }],
      },
      {
        name: "two",
        type: "http",
        url: "https://example.com/mcp",
        headers: [{ name: "Authorization", value: "Bearer private" }],
      },
    ],
    "/workspace",
  );
  const rpc = async (index: number, method: string, params = {}, id = 1) => {
    const response = await fetch(servers[index].url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    return response.json();
  };
  return { lease, servers, clients, rpc, authorize, connectClient };
}

it("keeps native endpoint URLs free of env and headers and routes calls after approval", async () => {
  const f = await fixture();
  expect(JSON.stringify(f.servers)).not.toContain("private");
  expect(f.clients[0].server.env).toEqual([{ name: "TOKEN", value: "private" }]);
  expect(f.clients[1].server.headers[0].value).toBe("Bearer private");
  expect((await f.rpc(0, "initialize")).result.capabilities).toEqual({ tools: {} });
  expect((await f.rpc(0, "tools/list")).result.tools[0].name).toBe("read_nonce");
  expect(
    (await f.rpc(1, "tools/call", { name: "read_nonce", arguments: { text: "中文" } })).result
      .content[0].text,
  ).toBe("nonce:two");
  expect(f.authorize).toHaveBeenCalledWith(
    "two",
    expect.objectContaining({ name: "read_nonce" }),
    { text: "中文" },
    expect.any(AbortSignal),
  );
  expect(f.clients[0].client.callTool).not.toHaveBeenCalled();
  expect((await fetch(f.servers[0].url + "/invalid")).status).toBe(404);
  expect(
    (await fetch(f.servers[0].url, { method: "POST", headers: { Origin: "https://example.com" } }))
      .status,
  ).toBe(405);
});

it("denied tools never reach the backend and responses do not expose errors or credentials", async () => {
  const f = await fixture(
    vi.fn(async () => {
      throw new Error("Bearer private");
    }),
  );
  const response = await f.rpc(0, "tools/call", { name: "read_nonce" });
  expect(response.error).toBeDefined();
  expect(JSON.stringify(response)).not.toContain("private");
  expect(f.clients[0].client.callTool).not.toHaveBeenCalled();
});

it("closes endpoints and upstream clients and rolls back partially opened servers", async () => {
  const f = await fixture();
  await f.lease.close();
  for (const { client } of f.clients) expect(client.close).toHaveBeenCalledTimes(1);
  await expect(fetch(f.servers[0].url)).rejects.toThrow();
  const close = vi.fn();
  const lease = new McpProxy({
    packageRoot: "/native",
    authorize: vi.fn(),
    connectClient: async () => ({
      close,
      listTools: async () => {
        throw new Error("secret");
      },
    }),
  });
  await expect(lease.open([{ name: "broken" }], "/workspace")).rejects.toMatchObject({
    mcpServer: "broken",
  });
  expect(close).toHaveBeenCalledTimes(1);
});

it("closing a connection cancels pending approval without executing the tool", async () => {
  const authorize = vi.fn(
    async (_server: string, _tool: unknown, _input: unknown, signal: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      }),
  );
  const f = await fixture(authorize);
  const pending = expect(f.rpc(0, "tools/call", { name: "read_nonce" })).rejects.toThrow();
  await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce());
  const signal = authorize.mock.calls[0][3];
  await f.lease.close();
  await pending;
  expect(signal.aborted).toBe(true);
  expect(f.clients[0].client.callTool).not.toHaveBeenCalled();
  for (const { client } of f.clients) expect(client.close).toHaveBeenCalledTimes(1);
  await expect(fetch(f.servers[0].url)).rejects.toThrow();
});
