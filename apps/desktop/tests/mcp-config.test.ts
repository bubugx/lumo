import { describe, expect, it } from "vitest";
import { parseMcpDocument } from "../src/lib/mcp-config";
describe("MCP form configuration", () => {
  it("preserves multiple services, arguments, OAuth and unknown fields through editing", () => {
    const source = {
      mcpServers: {
        local: {
          command: "npx",
          args: ["-y", "@example/mcp", "path with spaces"],
          env: { PROJECT: "workspace" },
          custom: true,
        },
        remote: {
          type: "http",
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer fixture" },
          oauth: { scopes: ["read"] },
        },
      },
      customTopLevel: true,
    };
    expect(parseMcpDocument(JSON.stringify(source))).toEqual(source);
    expect(parseMcpDocument('{"local":{"command":"npx"}}')).toEqual({
      mcpServers: { local: { command: "npx" } },
    });
  });
  it("rejects invalid addresses, missing commands, invalid arguments and header values", () => {
    for (const config of [
      {},
      { args: [] },
      { command: "npx", args: "-y" },
      { url: "file:///etc/passwd" },
      { url: "https://example.com", headers: { Count: 1 } },
    ]) {
      expect(() =>
        parseMcpDocument(JSON.stringify({ mcpServers: { test: config } })),
      ).toThrow();
    }
    expect(() => parseMcpDocument('{"mcpServers":[]}')).toThrow();
  });
});
