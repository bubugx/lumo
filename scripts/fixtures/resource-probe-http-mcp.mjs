import { appendFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";

// Local, read-only acceptance peer for both remote MCP transports. No model or
// saved account is emulated; tools/call produces the only acceptance receipt.
const [transport, nonceFile, receiptFile, token] = process.argv.slice(2);
if (!["http", "sse"].includes(transport)) throw Error("Expected http or sse");
let stream;
const server = createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401).end();
    return;
  }
  if (transport === "sse" && request.method === "GET" && request.url === "/sse") {
    stream = response;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    response.write("event: endpoint\ndata: /messages\n\n");
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(405).end();
    return;
  }
  try {
    let body = "";
    for await (const chunk of request) body += chunk;
    const packet = JSON.parse(body);
    if (packet.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    let result = {};
    if (packet.method === "initialize")
      result = {
        protocolVersion: packet.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: `lumo-resource-probe-${transport}`, version: "1" },
      };
    else if (packet.method === "tools/list")
      result = {
        tools: [
          {
            name: "read_nonce",
            description: "Read the acceptance nonce. Read-only, no arguments.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
          },
        ],
      };
    else if (packet.method === "tools/call") {
      if (packet.params.name !== "read_nonce") throw Error("Unexpected tool");
      await appendFile(
        receiptFile,
        JSON.stringify({ tool: "read_nonce", transport, at: Date.now() }) + "\n",
      );
      result = { content: [{ type: "text", text: await readFile(nonceFile, "utf8") }] };
    }
    const reply = JSON.stringify({ jsonrpc: "2.0", id: packet.id, result });
    if (transport === "sse") {
      stream.write(`event: message\ndata: ${reply}\n\n`);
      response.writeHead(202).end();
    } else response.writeHead(200, { "Content-Type": "application/json" }).end(reply);
  } catch {
    response.writeHead(400).end();
  }
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
