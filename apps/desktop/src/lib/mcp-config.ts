export type McpConfig = Record<string, unknown>;
export type McpDocument = {
  mcpServers: Record<string, McpConfig>;
  [key: string]: unknown;
};

export function parseMcpDocument(content: string): McpDocument {
  const data = JSON.parse(content);
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("MCP 配置必须是对象");
  // Accept the older bare server map without discarding any existing configuration.
  const document = data.mcpServers ? data : { mcpServers: data };
  const servers = document.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers))
    throw Error("mcpServers 必须是对象");
  const names = Object.keys(servers);
  if (!names.length) throw Error("请至少配置一个 MCP 服务");
  for (const [name, config] of Object.entries(servers)) {
    if (
      !name.trim() ||
      !config ||
      typeof config !== "object" ||
      Array.isArray(config)
    )
      throw Error("MCP 服务名称或配置无效");
    const c = config as McpConfig;
    if (c.url) {
      let url: URL;
      try {
        url = new URL(String(c.url));
      } catch {
        throw Error(`${name} 的服务地址无效`);
      }
      if (!["http:", "https:"].includes(url.protocol))
        throw Error("服务地址需要使用 HTTP 或 HTTPS");
    } else if (typeof c.command !== "string" || !c.command.trim())
      throw Error(`${name} 需要启动命令`);
    if (
      c.args !== undefined &&
      (!Array.isArray(c.args) || c.args.some((a) => typeof a !== "string"))
    )
      throw Error("参数必须是字符串数组");
    for (const field of ["env", "headers", "http_headers"]) {
      const pairs = c[field];
      if (
        pairs !== undefined &&
        (!pairs ||
          typeof pairs !== "object" ||
          Array.isArray(pairs) ||
          Object.values(pairs).some((v) => typeof v !== "string"))
      )
        throw Error(`${field} 必须是文本键值对`);
    }
  }
  return document;
}
