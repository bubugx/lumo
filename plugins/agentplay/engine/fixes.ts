import { sha, now, uuid } from "./util.ts";
const markers = (id) => {
  const key = String(id || "default").replace(/[^a-zA-Z0-9:._-]/g, "_");
  return {
    START: `<!-- lumo-agentplay:${key}:start -->`,
    END: `<!-- lumo-agentplay:${key}:end -->`,
  };
};
export function transform(before, action) {
  const { START, END } = markers(action._fixId);
  if (action.kind === "claude_md") {
    if (
      !Array.isArray(action.lines) ||
      !action.lines.length ||
      action.lines.some((l) => typeof l !== "string" || l.includes(START) || l.includes(END))
    )
      throw Error("修复内容无效");
    const block =
      START +
      "\n" +
      action.lines.map((l) => "- " + l.replaceAll("\n", " ")).join("\n") +
      "\n" +
      END;
    const i = before.indexOf(START),
      j = before.indexOf(END);
    if (i >= 0 !== j >= 0 || j < i) throw Error("已有管理区块不完整，请先检查文件");
    return i < 0
      ? before + (before && !before.endsWith("\n") ? "\n" : "") + "\n" + block + "\n"
      : before.slice(0, i) + block + before.slice(j + END.length);
  }
  const json = before.trim() ? JSON.parse(before) : {};
  if (!json || Array.isArray(json) || typeof json !== "object")
    throw Error("配置文件必须为 JSON 对象");
  if (action.kind === "settings_allow") {
    if (
      !/^Bash\([a-z0-9 _./:-]+\)$/.test(action.entry || "") ||
      /\*|sudo|rm |chmod|curl|wget/i.test(action.entry)
    )
      throw Error("授权规则需要人工检查，不能自动添加");
    json.permissions ??= {};
    json.permissions.allow ??= [];
    if (!Array.isArray(json.permissions.allow)) throw Error("已有授权配置格式不受支持");
    if (!json.permissions.allow.includes(action.entry)) json.permissions.allow.push(action.entry);
  } else if (action.kind === "stop_hook") {
    const safe =
      /^(?:(?:npm|pnpm|yarn|bun) (?:test|build|lint)|cargo (?:test|check|build)|go test|pytest|tsc)$/;
    const commands = String(action.command || "").split(" && ");
    if (!commands.length || commands.length > 3 || commands.some((c) => !safe.test(c)))
      throw Error("钩子只允许已识别的项目检查命令");
    json.hooks ??= {};
    json.hooks.Stop ??= [];
    if (!Array.isArray(json.hooks.Stop)) throw Error("已有钩子配置格式不受支持");
    if (
      !json.hooks.Stop.some((g) =>
        g.hooks?.some((h) => h.type === "command" && h.command === action.command),
      )
    )
      json.hooks.Stop.push({
        hooks: [{ type: "command", command: action.command }],
      });
  } else throw Error("不支持的修复类型");
  return JSON.stringify(json, null, 2) + "\n";
}
/** Serialized journal: persist the backup before touching project files. Native
 * optimistic hashes prevent another editor or plugin from being overwritten. */
export class FixStore {
  declare invoke: any;
  declare tail: any;

  constructor(invoke) {
    this.invoke = invoke;
    this.tail = Promise.resolve();
  }
  load() {
    return this.serial(() => this.reconcile());
  }
  private async reconcile() {
    const data = (await this.invoke("storage.get", { key: "fix-journal" })) || {
      entries: [],
      repos: {},
      pending: [],
      log: [],
      never: [],
    };
    let changed = false;
    for (const entry of data.entries.filter(
      (e) => e.state === "prepared" || e.state === "undoing",
    )) {
      try {
        const current = await this.invoke("execution.project.read", {
          root: entry.root,
          path: entry.file,
        });
        if (entry.state === "undoing") {
          entry.state = current.hash === entry.undoHash ? "undone" : "applied";
          delete entry.undoHash;
        } else
          entry.state =
            current.hash === entry.afterHash
              ? "applied"
              : current.hash === entry.hash
                ? "failed"
                : "conflict";
        changed = true;
      } catch {}
    }
    if (changed) await this.save(data);
    return data;
  }
  async save(data) {
    data.log = data.log.slice(-200);
    await this.invoke("storage.set", { key: "fix-journal", value: data });
  }
  serial(fn) {
    const p = this.tail.then(fn);
    this.tail = p.catch(() => {});
    return p;
  }
  async preview(root, action, fixId?: string) {
    const file = action.file;
    if (
      ![
        "AGENTS.md",
        "CLAUDE.local.md",
        "CLAUDE.md",
        ".claude/settings.local.json",
        ".claude/settings.json",
      ].includes(file)
    )
      throw Error("不支持的修复目标");
    const old = await this.invoke("execution.project.read", {
      root,
      path: file,
    });
    return {
      root,
      file,
      hash: old.hash,
      before: old.text,
      after: transform(old.text, { ...action, _fixId: fixId }),
    };
  }
  apply(
    root,
    fix,
    action,
    expected?: string,
    source = "manual",
    baseline = null,
    sessionIds: any = [],
  ) {
    return this.serial(async () => {
      const p = await this.preview(root, action, fix.id);
      if (expected && expected !== p.hash) throw Error("文件已改变，请重新预览");
      if (p.before === p.after) return { unchanged: true };
      const data = await this.reconcile();
      if (data.entries.filter((e) => e.state !== "undone").length >= 100)
        throw Error("修复记录已满，请先撤销旧记录");
      const entry: Record<string, any> = {
        ...p,
        id: uuid(),
        fixId: fix.id,
        title: fix.title,
        repo: fix.repo,
        kind: action.kind,
        action,
        source,
        at: now(),
        state: "prepared",
        afterHash: await sha(p.after),
        baseline,
        sessionIds,
      };
      data.entries.push(entry);
      await this.save(data);
      // Leave the prepared backup intact on an ambiguous write or commit.
      // load() resolves it against the actual file before the next operation.
      await this.invoke("execution.project.write", {
        root,
        path: p.file,
        expectedHash: p.hash,
        text: p.after,
      });
      entry.state = "applied";
      data.log.push({
        at: now(),
        kind: "applied",
        title: fix.title,
        repo: fix.repo,
        file: p.file,
        entry: entry.id,
      });
      await this.save(data);
      return { entry: entry.id };
    });
  }
  undo(id) {
    return this.serial(async () => {
      const data = await this.reconcile(),
        entry = data.entries.find((e) => e.id === id);
      if (!entry || !["applied", "prepared"].includes(entry.state))
        throw Error("未找到可撤销的记录");
      const current = await this.invoke("execution.project.read", {
        root: entry.root,
        path: entry.file,
      });
      let text;
      if (current.hash === entry.afterHash) text = entry.before;
      else if (entry.kind === "claude_md") {
        const { START, END } = markers(entry.fixId);
        const block = entry.after.slice(
          entry.after.indexOf(START),
          entry.after.indexOf(END) + END.length,
        );
        if (!current.text.includes(block)) throw Error("修复区块已被修改，无法安全撤销");
        const i = entry.before.indexOf(START),
          j = entry.before.indexOf(END);
        const original = i < 0 ? "" : entry.before.slice(i, j + END.length);
        text = current.text.replace(block, original);
      } else if (["settings_allow", "stop_hook"].includes(entry.kind)) {
        const original = entry.before.trim() ? JSON.parse(entry.before) : {},
          edited = JSON.parse(current.text);
        if (entry.kind === "settings_allow") {
          const value = entry.action.entry;
          if (original.permissions?.allow?.includes(value)) throw Error("该授权在修复前已存在");
          if (
            !Array.isArray(edited.permissions?.allow) ||
            !edited.permissions.allow.includes(value)
          )
            throw Error("授权规则已改变，无法安全撤销");
          edited.permissions.allow = edited.permissions.allow.filter((v) => v !== value);
        } else {
          const command = entry.action.command;
          const groups = edited.hooks?.Stop;
          if (!Array.isArray(groups)) throw Error("钩子配置已改变");
          const exact = JSON.stringify({
            hooks: [{ type: "command", command }],
          });
          const index = groups.findIndex((g) => JSON.stringify(g) === exact);
          if (index < 0) throw Error("钩子配置已改变，无法安全撤销");
          groups.splice(index, 1);
        }
        text = JSON.stringify(edited, null, 2) + "\n";
      } else throw Error("配置已被其他操作修改，请手动核对后撤销");
      entry.state = "undoing";
      entry.undoHash = await sha(text);
      await this.save(data);
      await this.invoke("execution.project.write", {
        root: entry.root,
        path: entry.file,
        expectedHash: current.hash,
        text,
      });
      delete entry.undoHash;
      entry.state = "undone";
      data.log.push({
        at: now(),
        kind: "undo",
        title: entry.title,
        repo: entry.repo,
        file: entry.file,
      });
      await this.save(data);
      return { ok: true };
    });
  }
}
