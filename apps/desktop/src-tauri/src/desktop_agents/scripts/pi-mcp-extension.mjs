// Explicitly loaded only by Lumo's pi-acp launcher. Registrations are session
// local; native mcp.json and account files remain owned by Pi.
import { readFile } from "node:fs/promises";
export default function lumoMcp(pi) {
  let lease;
  pi.on("session_start", async (_event, ctx) => {
    await lease?.close();
    const { packageRoot, cwd, servers, proxySource } = JSON.parse(
      await readFile(process.env.LUMO_PI_MCP_CONFIG, "utf8"),
    );
    const { McpProxy } = await import(
      "data:text/javascript;base64," + Buffer.from(proxySource).toString("base64")
    );
    lease = new McpProxy({
      packageRoot,
      authorize: async (server, tool, input, signal) => {
        signal.throwIfAborted();
        if (!(await ctx.ui.confirm(`${server} / ${tool.name}`, JSON.stringify(input))))
          throw new Error("MCP 调用未获授权");
        signal.throwIfAborted();
      },
    });
    const endpoints = await lease.open(servers, cwd);
    if (typeof pi.registerMcpServer !== "function") {
      await lease.close();
      throw new Error("此 Pi 版本不支持会话级 MCP 注册，请更新 Pi CLI。");
    }
    for (const endpoint of endpoints)
      pi.registerMcpServer(endpoint.name, { url: endpoint.url, exposure: "direct" });
  });
  pi.on("session_shutdown", async () => {
    await lease?.close();
    lease = undefined;
  });
}
