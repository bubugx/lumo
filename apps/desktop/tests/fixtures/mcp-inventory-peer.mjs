import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
let initialized = false;
for await (const line of createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.method === "initialize")
    send({
      jsonrpc: "2.0",
      id: r.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        serverInfo: { name: "inventory-fixture", version: "1" },
      },
    });
  else if (r.method === "notifications/initialized") initialized = true;
  else if (r.method === "tools/list") {
    if (!initialized) throw Error("initialize handshake incomplete");
    send({ jsonrpc: "2.0", method: "notifications/message", params: { data: "工具发现通知" } });
    send({
      jsonrpc: "2.0",
      id: r.id,
      result: r.params?.cursor
        ? {
            tools: [{ name: "second", description: "第二页工具" }],
            ...(process.env.LUMO_QA_REPEAT_CURSOR ? { nextCursor: "page2" } : {}),
          }
        : { tools: [{ name: "first", description: "第一页工具" }], nextCursor: "page2" },
    });
  }
}
