import { appendFile, readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const send = (id, result) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method === "initialize")
    send(request.id, {
      protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "lumo-resource-probe", version: "1" },
    });
  else if (request.method === "tools/list")
    send(request.id, {
      tools: [
        {
          name: "read_nonce",
          description: "Read the isolated acceptance nonce. Read-only, no arguments.",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
    });
  else if (request.method === "tools/call") {
    if (request.params.name !== "read_nonce") throw Error("Unexpected tool");
    if (process.argv[4] && process.env[process.argv[4]] !== "lumo-probe-value")
      throw Error("Probe environment was not forwarded");
    await appendFile(
      process.argv[3],
      JSON.stringify({ tool: "read_nonce", at: Date.now() }) + "\n",
    );
    send(request.id, {
      content: [{ type: "text", text: await readFile(process.argv[2], "utf8") }],
    });
  } else if (request.id !== undefined) send(request.id, {});
}
