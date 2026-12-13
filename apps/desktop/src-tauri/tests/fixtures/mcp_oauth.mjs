import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const state = {},
  streams = new Map();
const server = createServer(async (req, res) => {
  try {
    const base = `http://127.0.0.1:${server.address().port}`,
      url = new URL(req.url, base);
    const reply = (value, code = 200, headers = {}) => {
      const data = JSON.stringify(value);
      res.writeHead(code, { "Content-Type": "application/json", ...headers });
      res.end(data);
    };
    if (req.method === "GET") {
      const q = url.searchParams;
      if (url.pathname === "/metrics") return reply({ registrations: state.registrations || 0 });
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
        return reply({ resource: base + "/mcp", authorization_servers: [base + "/gateway"] });
      if (url.pathname === "/.well-known/oauth-authorization-server/gateway")
        return reply({ issuer: base + "/tenant" });
      if (url.pathname === "/tenant/.well-known/openid-configuration")
        return reply({
          issuer: base + "/tenant/",
          authorization_endpoint: base + "/authorize",
          token_endpoint: base + "/token",
          registration_endpoint: base + "/register",
          code_challenge_methods_supported: ["S256"],
        });
      if (url.pathname === "/.well-known/oauth-authorization-server/foreign")
        return reply({ issuer: "https://other.example.test/tenant" });
      if (url.pathname === "/authorize") {
        assert.equal(q.get("code_challenge_method"), "S256");
        assert.equal(q.get("resource"), base + "/mcp");
        state.challenge = q.get("code_challenge");
        return reply({}, 302, {
          Location:
            q.get("redirect_uri") +
            "?" +
            new URLSearchParams({ code: "fixture-code", state: q.get("state") }),
        });
      }
      if (url.pathname === "/events") {
        const id = randomUUID();
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("event: endpoint\ndata: /messages?sid=" + id + "\n\n");
        streams.set(id, res);
        req.on("close", () => streams.delete(id));
        return;
      }
      return reply({}, 404);
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    if (url.pathname === "/register") {
      state.registrations = (state.registrations || 0) + 1;
      if (state.registrations > 1) return reply({}, 429);
      const v = JSON.parse(body);
      assert.equal(v.token_endpoint_auth_method, "none");
      assert(v.redirect_uris[0].startsWith("http://127.0.0.1:"));
      return reply({ client_id: "fixture-client" });
    }
    if (url.pathname === "/token") {
      const q = new URLSearchParams(body);
      assert.equal(q.get("resource"), base + "/mcp");
      if (q.get("grant_type") === "authorization_code") {
        assert.equal(
          createHash("sha256").update(q.get("code_verifier")).digest("base64url"),
          state.challenge,
        );
        assert.equal(q.get("code"), "fixture-code");
      } else assert.equal(q.get("refresh_token"), "fixture-refresh");
      return reply({
        access_token: "fixture-access",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "fixture-refresh",
      });
    }
    const v = JSON.parse(body);
    const initialized = {
      protocolVersion: "2025-03-26",
      capabilities: {},
      serverInfo: { name: "fixture", version: "1" },
    };
    if (url.pathname === "/public") return reply({ jsonrpc: "2.0", id: v.id, result: initialized });
    const result =
      v.method === "initialize"
        ? initialized
        : v.params?.cursor
          ? {
              tools: [
                { name: "second", description: "第二项工具", inputSchema: { type: "object" } },
              ],
            }
          : {
              tools: [{ name: "first", description: "中文工具", inputSchema: { type: "object" } }],
              nextCursor: "next",
            };
    if (url.pathname === "/paged")
      return v.id == null ? reply({}) : reply({ jsonrpc: "2.0", id: v.id, result });
    if (url.pathname === "/messages") {
      reply({}, 202);
      if (v.id == null) return;
      const stream = streams.get(url.searchParams.get("sid"));
      if (!stream) return;
      const bytes = Buffer.from(
        "event: message\r\ndata: " +
          JSON.stringify({ jsonrpc: "2.0", id: v.id, result }) +
          "\r\n\r\n",
      );
      // Deliberately split UTF-8 Chinese text across network chunks.
      for (let i = 0; i < bytes.length; i += 2) stream.write(bytes.subarray(i, i + 2));
      return;
    }
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== "Bearer fixture-access")
        return reply({}, 401, {
          "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
        });
      if (v.method === "initialize")
        return reply({ jsonrpc: "2.0", id: v.id, result: initialized }, 200, {
          "Mcp-Session-Id": "fixture-session",
        });
      assert.equal(req.headers["mcp-session-id"], "fixture-session");
      if (v.method === "notifications/initialized") return reply({});
      return reply({
        jsonrpc: "2.0",
        id: v.id,
        result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] },
      });
    }
    reply({}, 404);
  } catch (error) {
    res.writeHead(500);
    res.end(String(error));
  }
});
server.listen(Number(process.env.LUMO_QA_PORT) || 0, "127.0.0.1", () =>
  console.log(server.address().port),
);
