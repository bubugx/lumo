type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value && typeof value === "object" ? (value as RecordValue) : {};
const text = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value.filter((item) => typeof item === "string").join(" ")
      : "";

export type LumoApproval =
  | { lumoAction: "projectSetup"; name: string; workspaceId?: string }
  | {
      lumoAction: "teamPlan";
      title: string;
      objective: string;
      projectName: string;
      roles: { id: string; name: string }[];
      coordinatorId: string;
      tasks: {
        id: string;
        title: string;
        roleId: string;
        instruction: string;
        deliverable: string;
        dependsOn: string[];
      }[];
    };

export function lumoApproval(input: unknown): LumoApproval | undefined {
  const params = record(record(input).lumo ?? input);
  if (params.lumoAction === "projectSetup") {
    return {
      lumoAction: "projectSetup",
      name: text(params.name),
      workspaceId: text(params.workspaceId) || undefined,
    };
  }
  if (
    params.lumoAction !== "teamPlan" ||
    !Array.isArray(params.tasks) ||
    !Array.isArray(params.roles)
  )
    return;
  return {
    lumoAction: "teamPlan",
    title: text(params.title),
    objective: text(params.objective),
    projectName: text(params.projectName),
    coordinatorId: text(params.coordinatorId),
    roles: params.roles.map((role) => ({
      id: text(record(role).id),
      name: text(record(role).name),
    })),
    tasks: params.tasks.map((entry) => {
      const task = record(entry);
      return {
        id: text(task.id),
        title: text(task.title),
        roleId: text(task.roleId),
        instruction: text(task.instruction),
        deliverable: text(task.deliverable),
        dependsOn: Array.isArray(task.dependsOn)
          ? task.dependsOn.filter((id): id is string => typeof id === "string")
          : [],
      };
    }),
  };
}

export function approvalDetails(title: string, input: unknown, remote = false) {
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
  const fileApproval = (params.approvalMethod || title) === "item/fileChange/requestApproval";
  const filePreview = fileApproval ? text(params.fileChangePreview) : "";
  const filePaths = fileApproval
    ? [text(params.path), text(params.file_path), text(params.grantRoot)]
    : [];
  const target = text(args.url ?? args.pattern);
  const fallback = !title || title.includes("/request") ? "授权 Agent 操作" : title;
  const unique = (parts: string[]) =>
    [...new Set(parts.filter((part) => (fileApproval ? part.trim() : part)))].join("\n");
  const description = unique([
    filePreview,
    toolTitle,
    reason,
    target,
    ...filePaths,
    ...paths,
    ...scopes,
  ]);
  // The desktop relay caps descriptions at 3000 UTF-16 units. Never let a
  // long reason push the requested write scope off an actionable mobile card.
  if (
    remote &&
    fileApproval &&
    (description.length > 3000 || new TextEncoder().encode(JSON.stringify(params)).length > 24000)
  ) {
    const prioritized = unique([
      text(params.grantRoot),
      ...filePaths,
      filePreview,
      ...paths,
      toolTitle,
      reason,
      target,
      ...scopes,
    ]);
    return {
      title: operation || fallback,
      description:
        prioritized.length > 3000
          ? prioritized.slice(0, 2999).replace(/[\uD800-\uDBFF]$/, "") + "…"
          : prioritized,
      command,
      localOnly: true,
    };
  }
  return {
    title:
      operation || (command ? "执行命令" : scopes.length ? "授予额外权限" : toolTitle || fallback),
    description,
    command,
  };
}
