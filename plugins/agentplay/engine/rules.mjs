import { purpose, number } from "./util.mjs";
/** Suggestions are derived from observed counts. Commands keep their recorded
 * scope; no rule guesses a replacement command or credentials. */
export function suggestions(maps, projects, facts) {
  const fixes = [];
  const add = (
    repo,
    rule,
    subject,
    title,
    pattern,
    effect,
    sessions,
    actions = [],
    component = "environment",
  ) =>
    fixes.push({
      id: [rule, repo, subject].join(":"),
      rule,
      repo,
      component,
      title,
      pattern,
      effect,
      points: 0,
      sessions: [...new Set(sessions)],
      actions,
    });
  for (const project of projects) {
    const relevant = maps.filter((m) =>
      m.repos.some((r) => r.name === project.name),
    );
    const rows = relevant.map((m) => ({ id: m.session.id, f: facts(m) }));
    const edited = rows.filter((r) => r.f.edited),
      unverified = edited.filter((r) => !r.f.verifyAfterLastEdit);
    const commands = new Map();
    for (const m of relevant)
      for (const e of m.events) {
        if (!e.verb) continue;
        let c = commands.get(e.verb);
        if (!c) {
          c = {
            calls: 0,
            errors: 0,
            denied: 0,
            outBytes: 0,
            sessions: [],
            deniedSessions: new Set(),
          };
          commands.set(e.verb, c);
        }
        c.calls++;
        c.errors += +!!e.err;
        c.outBytes += number(e.outBytes);
        c.sessions.push(m.session.id);
        if (e.errClass === "permission_denied") {
          c.denied++;
          c.deniedSessions.add(m.session.id);
        }
      }
    const passing = [...commands]
      .filter(
        ([v, c]) => purpose(v) && c.calls >= 3 && 1 - c.errors / c.calls >= 0.6,
      )
      .sort((a, b) => b[1].calls - a[1].calls)
      .slice(0, 2)
      .map(([v]) => v);
    if (
      edited.length >= 5 &&
      unverified.length / edited.length > 0.3 &&
      passing.length
    )
      add(
        project.name,
        "verify_before_stop",
        "checks",
        "交付前运行已验证的检查",
        `${unverified.length}/${edited.length} 个修改会话缺少最后一次修改后的成功检查`,
        `参考命令：${passing.join("、")}`,
        unverified.map((r) => r.id),
        [
          {
            kind: "claude_md",
            label: "添加验证约定",
            file: "AGENTS.md",
            lines: [
              `交付前运行本项目已验证的检查：${passing.join("；")}。检查失败时说明原因。`,
            ],
          },
        ],
        "verification",
      );
    if (
      fixes.at(-1)?.rule === "verify_before_stop" &&
      passing.every((v) =>
        /^(?:(?:npm|pnpm|yarn|bun) (?:test|build|lint)|cargo (?:test|check|build)|go test|pytest|tsc)$/.test(
          v,
        ),
      )
    )
      fixes.at(-1).actions.push({
        kind: "stop_hook",
        label: "添加结束检查钩子",
        file: ".claude/settings.local.json",
        command: passing.join(" && "),
      });
    for (const [verb, c] of commands) {
      if (c.deniedSessions.size >= 3)
        add(
          project.name,
          "allow_command",
          verb,
          `检查 ${verb} 的执行授权`,
          `${c.denied} 次权限拒绝，涉及 ${c.deniedSessions.size} 个会话`,
          "核对命令后，为该项目添加精确授权",
          c.sessions,
          [
            {
              kind: "settings_allow",
              label: "添加精确授权",
              file: ".claude/settings.local.json",
              entry: `Bash(${verb})`,
            },
          ],
        );
      const quiet = {
        "npm test": "npm test -- --silent",
        "cargo test": "cargo test --quiet",
        pytest: "pytest -q",
      }[verb];
      if (quiet && c.calls >= 10 && c.outBytes / c.calls >= 12000)
        add(
          project.name,
          "quiet_output",
          verb,
          `减少 ${verb} 的输出`,
          `${c.calls} 次调用平均输出 ${Math.round(c.outBytes / c.calls)} 字节`,
          "默认使用简洁输出；失败时再展开日志",
          c.sessions,
          [
            {
              kind: "claude_md",
              label: "添加日志约定",
              file: "AGENTS.md",
              lines: [`默认运行 ${quiet}；失败时再查看对应测试的完整输出。`],
            },
          ],
          "context",
        );
    }
  }
  for (const kind of ["mcp", "hook", "subagent"]) {
    const grouped = new Map();
    for (const m of maps)
      for (const e of m.events) {
        if (e.kind !== kind && !(kind === "hook" && e.source === "hook"))
          continue;
        const name = e.server || e.hook || e.subagentType || e.tool || kind;
        const c = grouped.get(name) || { calls: 0, fails: 0, sessions: [] };
        c.calls++;
        c.fails += +!!e.err;
        if (e.err) c.sessions.push(m.session.id);
        grouped.set(name, c);
      }
    for (const [name, c] of grouped) {
      const bad =
        kind === "mcp"
          ? c.calls >= 10 && c.fails / c.calls > 0.2
          : kind === "hook"
            ? c.fails >= 5
            : c.calls >= 5 && c.fails / c.calls > 0.3;
      if (bad)
        add(
          "",
          `broken_${kind}`,
          name,
          `检查 ${name} ${kind === "mcp" ? "服务" : kind === "hook" ? "钩子" : "子智能体"}`,
          `${c.calls} 次调用中有 ${c.fails} 次失败`,
          "检查配置与错误记录，确认后重试",
          c.sessions,
        );
    }
  }
  return fixes;
}
