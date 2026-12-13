type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value && typeof value === "object" ? (value as RecordValue) : {};
const text = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.filter((item) => typeof item === "string").join(" ")
      : "";

export function approvalDetails(title: string, input: unknown) {
  const params = record(input);
  const tool = record(params.toolCall);
  const args = record(tool.rawInput ?? tool.raw_input ?? params.input);
  const kind = text(tool.kind);
  const operation = (
    {
      execute: "执行命令",
      edit: "修改文件",
      delete: "删除文件",
      move: "移动文件",
      read: "读取文件",
      search: "搜索文件",
      fetch: "访问网络",
      bash: "执行命令",
      write: "写入文件",
      multiedit: "批量修改文件",
      webfetch: "访问网络",
      "item/commandexecution/requestapproval": "执行命令",
      "item/filechange/requestapproval": "修改文件",
      "item/permissions/requestapproval": "授予额外权限",
    } as Record<string, string>
  )[(kind || text(params.approvalMethod) || title || "").toLowerCase()];
  const command = text(params.command ?? args.command ?? args.cmd);
  const paths = Array.isArray(tool.locations)
    ? tool.locations.map((location) => text(record(location).path)).filter(Boolean)
    : [
        text(params.path ?? params.file_path ?? params.grantRoot ?? args.path ?? args.file_path),
      ].filter(Boolean);
  const permissions = record(params.permissions);
  const scopes = [
    ...(record(permissions.network).enabled === true ? ["访问网络"] : []),
    ...(["read", "write"] as const).flatMap((access) => {
      const entries = record(permissions.fileSystem)[access];
      return Array.isArray(entries)
        ? entries.map((path) => (access === "read" ? "读取 " : "写入 ") + text(path))
        : [];
    }),
  ];
  const toolTitle = text(tool.title);
  const reason = text(params.reason ?? args.description);
  const target = text(args.url ?? args.pattern);
  const fallback = !title || title.includes("/request") ? "授权 Agent 操作" : title;
  return {
    title:
      operation || (command ? "执行命令" : scopes.length ? "授予额外权限" : toolTitle || fallback),
    description: [
      ...new Set([toolTitle, reason, target, ...paths, ...scopes].filter(Boolean)),
    ].join("\n"),
    command,
  };
}
