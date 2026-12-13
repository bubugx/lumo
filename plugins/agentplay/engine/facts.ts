import { suggestions } from "./rules.ts";
import { nonCalls, number, purpose } from "./util.ts";
export function facts(map) {
  const events = map.events,
    totals = map.totals;
  const out: Record<string, any> = {
    outcome: map.session.outcome || "incomplete",
    edited: events.some((e) => e.kind === "edit"),
    prsCreated: number(totals.prsCreated),
    prsMerged: events.filter((e) => e.kind === "pr_merge").length,
    costUsd: number(totals.costUsd),
    hasCost: totals.costUsd != null,
    costByModel: {},
    calls: totals.calls,
    errors: totals.errors,
    retries: number(totals.retries),
    cmd: {},
    errorsBySource: {},
    files: {},
    compactions: 0,
    preTokens: [],
    rereadsAfterCompaction: 0,
    verifyAfterLastEdit: false,
    waste: { retry: 0, abandoned: 0, cacheMiss: 0, reread: 0, deadSubagent: 0 },
    stallMs: 0,
    firstPromptChars: number(events.find((e) => e.kind === "user")?.chars),
    userTurns: totals.userTurns,
  };
  let compacted = false,
    lastEdit = -1,
    lastVerify = -1;
  const read = new Set();
  for (const e of events) {
    if (e.kind === "llm") {
      out.costByModel[e.model || "unknown"] =
        (out.costByModel[e.model || "unknown"] || 0) + number(e.cost);
    }
    if (e.kind === "edit") lastEdit = e.seq;
    if (e.kind === "verify" && !e.err) lastVerify = e.seq;
    if (e.kind === "compaction") {
      out.compactions++;
      compacted = true;
      if (e.preTokens != null) out.preTokens.push(e.preTokens);
    }
    if (e.kind === "delay" && e.cause === "stall") out.stallMs += number(e.ms);
    if (e.verb && !nonCalls.has(e.kind)) {
      const c = (out.cmd[e.verb] ||= {
        calls: 0,
        fails: 0,
        retries: 0,
        byClass: {},
      });
      c.calls++;
      if (e.err) {
        c.fails++;
        c.byClass[e.errClass || "unknown"] = (c.byClass[e.errClass || "unknown"] || 0) + 1;
      }
      if (e.retryOf != null) c.retries++;
    }
    if (e.err) {
      const src = e.source || (e.kind === "mcp" ? "mcp" : "tool"),
        cls = e.errClass || "unknown";
      const group = (out.errorsBySource[src] ||= {});
      group[cls] = (group[cls] || 0) + 1;
    }
    for (const t of e.targets || [])
      if (t.file != null && t.touch === "read") {
        if (compacted && read.has(t.file)) out.rereadsAfterCompaction++;
        read.add(t.file);
      }
  }
  out.verifyAfterLastEdit = lastEdit >= 0 && lastVerify > lastEdit;
  for (const f of map.files) {
    const repo = map.repos.find((r) => r.id === f.repo)?.name || f.repo;
    out.files[repo + ":" + f.path] = {
      hits: f.hits,
      reads: f.reads,
      edits: f.edits,
    };
  }
  // Only attribute costs explicitly associated with a call. Aggregate run costs
  // cannot be assigned to retry/cache buckets without inventing precision.
  for (const e of events) {
    if (nonCalls.has(e.kind) || !number(e.cost)) continue;
    const bucket =
      e.retryOf != null ? "retry" : e.kind === "subagent" && e.err ? "deadSubagent" : null;
    if (bucket) out.waste[bucket] += number(e.cost);
  }
  return out;
}
// Maps are immutable snapshots; a changed journal produces a new map object.
const factCache = new WeakMap();
export function stats(maps) {
  return {
    sessions: maps.map((m) => ({
      sessionId: m.session.id,
      sessionDate: m.session.startedAt.slice(0, 10),
      startedAt: m.session.startedAt,
      agentTool: m.session.agentTool,
      models: m.session.models,
      repos: m.repos.map((r) => r.name),
      facts: factCache.has(m) ? factCache.get(m) : (factCache.set(m, facts(m)), factCache.get(m)),
    })),
  };
}
export function health(maps, projects: any = [], applied: any = []) {
  const rows = stats(maps).sessions;
  let edited = 0,
    opened = 0,
    verified = 0,
    calls = 0,
    errors = 0,
    retries = 0,
    reads = 0,
    rereads = 0,
    compacting = 0,
    configErrors = 0,
    cache = 0,
    input = 0;
  for (const r of rows) {
    const f = r.facts;
    edited += +f.edited;
    opened += +(f.edited && f.prsCreated > 0);
    verified += +(f.edited && f.verifyAfterLastEdit);
    calls += f.calls;
    errors += f.errors;
    retries += f.retries;
    reads += Object.values<{ reads: number }>(f.files).reduce<number>((s, f) => s + f.reads, 0);
    rereads += f.rereadsAfterCompaction;
    compacting += +(f.compactions > 0);
    for (const g of Object.values(f.errorsBySource))
      for (const [k, n] of Object.entries(g))
        if (["authentication", "permission_denied", "not_found"].includes(k)) configErrors += n;
  }
  for (const m of maps)
    for (const e of m.events)
      if (e.kind === "llm") {
        cache += number(e.cr);
        input += number(e.in) + number(e.cr) + number(e.cw);
      }
  const errPart = calls ? 1 - Math.min(1, (4 * (errors + retries)) / calls) : null;
  const components = (
    [
      [
        "shipping",
        "交付",
        edited ? opened / edited : null,
        [
          ["修改过文件的会话", edited],
          ["创建合并请求", opened],
        ],
      ],
      [
        "verification",
        "验证",
        edited ? verified / edited : null,
        [
          ["完成修改后验证", verified],
          ["修改过文件的会话", edited],
        ],
      ],
      [
        "efficiency",
        "执行效率",
        errPart == null ? null : input ? 0.5 * errPart + (0.5 * cache) / input : errPart,
        [
          ["工具调用", calls],
          ["错误与重试", errors + retries],
        ],
      ],
      [
        "context",
        "上下文",
        rows.length
          ? 0.6 * (1 - compacting / rows.length) +
            0.4 * (1 - Math.min(1, reads ? rereads / reads : 0))
          : null,
        [
          ["发生压缩的会话", compacting],
          ["压缩后重复读取", rereads],
        ],
      ],
      [
        "environment",
        "环境",
        calls ? 1 - Math.min(1, (10 * configErrors) / calls) : null,
        [
          ["配置相关错误", configErrors],
          ["工具调用", calls],
        ],
      ],
    ] as const
  ).map(([key, name, value, inputs]) => ({
    key,
    name,
    value,
    points: value == null ? null : Math.round(value * 200) / 10,
    prevPoints: null,
    inputs,
    worst: [],
  }));
  const fixes = suggestions(maps, projects, facts);
  return {
    sessions: rows.length,
    minSessions: 10,
    score:
      rows.length < 10 ? null : Math.round(components.reduce((s, c) => s + (c.points ?? 20), 0)),
    prevScore: null,
    components,
    fixes,
    titles: Object.fromEntries(maps.map((m) => [m.session.id, m.session.title || null])),
    repos: projects.map((p) => ({
      name: p.name,
      root: p.path,
      granted: !!p.granted,
    })),
    applied,
  };
}
