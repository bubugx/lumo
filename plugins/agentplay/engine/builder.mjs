import {
  nonCalls,
  number,
  sha,
  hmac,
  normalize,
  basename,
  toolKind,
  commandVerb,
} from "./util.mjs";
/** Portable map builder. Inputs are protocol-neutral metadata; no transcript
 * body, tool output or full shell arguments are copied into its result. */
export async function buildSession(
  records,
  {
    pathMode = "relative",
    key = "",
    projects = [],
    id,
    title,
    approximate = false,
    source = "lumo",
    requestsKnown = false,
  } = {},
) {
  const rows = records
    .filter((r) => r && Number.isFinite(r.at) && r.runId)
    .sort((a, b) => a.at - b.at || (a.seq || 0) - (b.seq || 0));
  const starts = new Map(
    rows.filter((r) => r.kind === "start").map((r) => [r.runId, r]),
  );
  if (!starts.size) throw Error("缺少会话起始记录");
  const first = [...starts.values()][0];
  id ||= "lumo:" + first.sessionId;
  const t0 = rows[0].at;
  const multi = new Set([...starts.values()].map((r) => r.agentId)).size > 1;
  const lane = (run) => (multi ? "agent-" + starts.get(run)?.agentId : "main");
  const repos = [],
    files = [],
    events = [],
    agents = [{ id: "main", parent: null, kind: "main" }],
    fileByPath = new Map(),
    toolUpdates = new Map(),
    finished = new Map(),
    counters = new Map(),
    costCounters = new Map(),
    usageKnown = new Set(),
    costKnown = new Set();
  for (const r of starts.values()) {
    const aid = lane(r.runId);
    if (!agents.some((a) => a.id === aid))
      agents.push({
        id: aid,
        parent: "main",
        kind: "subagent",
        subagentType: r.agentId,
      });
  }
  const redact = async (path) => {
    if (pathMode === "relative") return path;
    if (pathMode === "dirs_only") {
      const parts = path.split("/");
      parts[parts.length - 1] = "•" + (await sha(path)).slice(0, 6);
      return parts.join("/");
    }
    return (await Promise.all(path.split("/").map((p) => hmac(p, key)))).join(
      "/",
    );
  };
  const target = async (path, touch, cwd) => {
    path = normalize(path);
    cwd = normalize(cwd);
    if (!path) return null;
    if (!/^(\/|[A-Za-z]:\/)/.test(path)) path = cwd ? cwd + "/" + path : path;
    const roots = projects
      .map((p) => normalize(p.path))
      .filter((p) => path === p || path.startsWith(p + "/"))
      .sort((a, b) => b.length - a.length);
    const root =
      roots[0] ||
      (cwd && (path === cwd || path.startsWith(cwd + "/")) ? cwd : null);
    if (!root)
      return {
        scope: "outside",
        label: path.startsWith("/tmp/") ? "/tmp（临时文件）" : "仓库外文件",
        touch,
      };
    if (path === root || path.slice(root.length + 1).startsWith(".git/"))
      return null;
    const relative = path.slice(root.length + 1);
    if (relative.split("/").includes("..")) return null;
    let repo = repos.find((r) => r._root === root);
    if (!repo) {
      repo = {
        id: "r" + repos.length,
        name:
          pathMode === "hashed"
            ? await hmac(basename(root), key)
            : projects.find((p) => normalize(p.path) === root)?.name ||
              basename(root),
        remote: null,
        _root: root,
      };
      repos.push(repo);
    }
    let file = fileByPath.get(path);
    if (!file) {
      file = {
        id: files.length,
        repo: repo.id,
        path: await redact(relative),
        reads: 0,
        edits: 0,
        hits: 0,
        first: events.length,
      };
      files.push(file);
      fileByPath.set(path, file);
    }
    file[touch === "read" ? "reads" : touch === "edit" ? "edits" : "hits"]++;
    return { file: file.id, touch };
  };
  for (const r of rows)
    if (r.kind === "tool") {
      const k = r.runId + ":" + (r.id || r.seq);
      const old = toolUpdates.get(k);
      if (!old) toolUpdates.set(k, { ...r });
      else {
        for (const [key, value] of Object.entries(r))
          if (
            value != null &&
            !["at", "seq"].includes(key) &&
            !(key === "tool" && value === "tool_result")
          )
            old[key] = value;
        old.endedAt = r.at;
      }
    }
  const emitted = new Set();
  const add = (r, kind, extra = {}) => {
    const event = {
      kind,
      agent: lane(r.runId),
      t: Math.max(0, r.at - t0),
      seq: events.length,
      ...extra,
    };
    events.push(event);
    return event;
  };
  for (const original of rows) {
    if (!starts.has(original.runId)) continue;
    let r = original;
    const aid = lane(r.runId),
      meta = starts.get(r.runId);
    switch (r.kind) {
      case "start":
        add(r, "user", { chars: number(r.chars) });
        break;
      case "tool": {
        const k = r.runId + ":" + (r.id || r.seq);
        if (emitted.has(k)) break;
        emitted.add(k);
        r = toolUpdates.get(k);
        const kind = r.mapKind || toolKind(r.tool, { verb: r.verb });
        const ev = add(r, kind, { tool: r.tool || "tool", err: !!r.error });
        if (r.error) ev.errClass = r.errorClass || "tool_error";
        if (r.verb) ev.verb = commandVerb(r.verb);
        if (r.dur || r.endedAt)
          ev.dur = Math.max(number(r.dur), number(r.endedAt) - r.at);
        if (r.skill) ev.skill = r.skill;
        if (kind === "mcp") {
          const parts = String(r.tool).split("__");
          ev.server = parts[1] || "mcp";
        }
        if (kind === "subagent") ev.subagentType = r.subagent_type || "agent";
        const targets = [];
        const paths = [
          r.file_path,
          r.path,
          ...(Array.isArray(r.paths) ? r.paths : []),
        ].filter(Boolean);
        for (const p of [...new Set(paths)].slice(0, 100)) {
          const t = await target(
            p,
            kind === "edit" ? "edit" : kind === "search" ? "hit" : "read",
            meta.cwd,
          );
          if (t) targets.push(t);
        }
        if (targets.length) ev.targets = targets;
        break;
      }
      case "usage": {
        if (r.scope === "context") {
          if (r.contextUsed != null)
            add(r, "context", { context: number(r.contextUsed) });
          break;
        }
        usageKnown.add(aid);
        const k = JSON.stringify([
          meta.agentId,
          r.source,
          r.scope,
          r.scopeId || r.runId,
        ]);
        const prev = counters.get(k) || {};
        const current = {
          in: number(r.inputTokens),
          out: number(r.outputTokens),
          cr: number(r.cachedInputTokens),
          cw: number(r.cacheWriteInputTokens),
        };
        const d = Object.fromEntries(
          Object.entries(current).map(([k, v]) => [
            k,
            Math.max(0, v - number(prev[k])),
          ]),
        );
        counters.set(
          k,
          Object.fromEntries(
            Object.entries(current).map(([key, value]) => [
              key,
              Math.max(value, number(prev[key])),
            ]),
          ),
        );
        const cost =
          r.costUsd == null
            ? null
            : Math.max(0, number(r.costUsd) - number(costCounters.get(k)));
        if (cost !== null) {
          costCounters.set(k, r.costUsd);
          costKnown.add(aid);
        }
        if (Object.values(d).some(Boolean) || cost) {
          const ev = add(r, "llm", {
            model: r.model || meta.model || "unknown",
            in: Math.max(0, d.in - d.cr - d.cw),
            out: d.out,
            cr: d.cr,
            cw: d.cw,
            aggregate: !requestsKnown,
          });
          if (cost !== null) ev.cost = cost;
        }
        break;
      }
      case "text":
      case "thought":
        add(r, r.kind === "text" ? "llm_output" : "thinking", {
          textChars: number(r.chars),
        });
        break;
      case "error":
        add(r, "error", {
          err: true,
          source: r.source || "llm",
          errClass: r.errorClass || "agent_error",
        });
        break;
      case "done":
        finished.set(r.runId, r.status || "completed");
        add(r, "run_end");
        break;
      case "compaction":
        add(r, "compaction", {
          preTokens: number(r.preTokens),
          postTokens: number(r.postTokens),
        });
        break;
      case "approval":
      case "approval_resolved":
        add(r, r.kind);
        break;
      case "event":
        add(r, r.eventKind, { ...r.event, agent: aid });
        break;
    }
  }
  const recent = new Map();
  for (const e of events) {
    if (nonCalls.has(e.kind)) continue;
    const k = JSON.stringify([e.agent, e.tool, e.verb, e.server, e.targets]);
    const previous = recent.get(k);
    if (previous?.err && e.seq - previous.seq <= 12) {
      e.retryOf = previous.seq;
      e.attempt = (previous.attempt || 1) + 1;
    }
    recent.set(k, e);
  }
  const derived = [];
  for (const e of events)
    if (!nonCalls.has(e.kind) && number(e.dur) >= 10000)
      derived.push({
        kind: "delay",
        agent: e.agent,
        t: e.t + 0.5,
        cause: e.kind === "subagent" ? "subagent" : "tool",
        ms: e.dur,
        _ref: e,
      });
  for (let i = 1; i < events.length; i++) {
    const a = events[i - 1],
      b = events[i],
      gap = b.t - a.t;
    if (
      a.agent === "main" &&
      b.agent === "main" &&
      gap >= 60000 &&
      a.kind !== "user" &&
      b.kind !== "user" &&
      number(a.dur) < gap * 0.8
    )
      derived.push({
        kind: "delay",
        agent: "main",
        t: a.t + 0.5,
        cause: "stall",
        ms: gap,
      });
  }
  const all = [...events, ...derived].sort((a, b) => a.t - b.t);
  const totalEvents = all.length;
  const kept = all.slice(0, 20000);
  const oldSeq = new Map(events.map((e) => [e.seq, e]));
  kept.forEach((e, i) => {
    if (e.retryOf != null) e._retry = oldSeq.get(e.retryOf);
    e.seq = i;
  });
  for (const e of kept) {
    if (e._retry) e.retryOf = e._retry.seq;
    if (e._ref) e.ref = e._ref.seq;
    delete e._ref;
    delete e._retry;
    e.lumoUsageKnown = usageKnown.has(e.agent);
    e.lumoCostKnown = costKnown.has(e.agent);
    e.lumoRequestsKnown = requestsKnown;
  }
  let task = 0;
  const tasks = [];
  for (let i = 0; i < kept.length; i++) {
    const e = kept[i];
    if (e.kind === "user") {
      if (tasks.length) {
        tasks.at(-1).endSeq = i - 1;
        tasks.at(-1).endT = kept[i - 1].t;
      }
      tasks.push({
        n: ++task,
        name: null,
        source: "turns",
        startSeq: i,
        startT: e.t,
        firstTurn: task,
        lastTurn: task,
      });
    }
    if (task) e.task = task;
  }
  if (tasks.length) {
    tasks.at(-1).endSeq = kept.length - 1;
    tasks.at(-1).endT = kept.at(-1)?.t || 0;
  }
  const duration = Math.max(...all.map((e) => e.t + number(e.dur)), 0);
  const calls = kept.filter((e) => !nonCalls.has(e.kind)),
    llm = kept.filter((e) => e.kind === "llm");
  const errors = kept.filter((e) => e.err);
  const errorsBySource = {},
    errorsByClass = {};
  for (const e of errors) {
    const src = e.source || (e.kind === "mcp" ? "mcp" : "tool"),
      cls = e.errClass || "unknown";
    errorsBySource[src] = (errorsBySource[src] || 0) + 1;
    errorsByClass[cls] = (errorsByClass[cls] || 0) + 1;
  }
  const totals = {
    calls: calls.length,
    requests: requestsKnown ? llm.length : null,
    userTurns: kept.filter((e) => e.kind === "user").length,
    subagents: agents.length - 1,
    errors: errors.length,
    tokens: usageKnown.size
      ? llm.reduce((s, e) => s + e.in + e.out + e.cr + e.cw, 0)
      : null,
    costUsd: costKnown.size
      ? llm.reduce((s, e) => s + number(e.cost), 0)
      : null,
    filesTouched: files.length,
    outputTokens: usageKnown.size ? llm.reduce((s, e) => s + e.out, 0) : null,
    errorsBySource,
    errorsByClass,
    retries: kept.filter((e) => e.retryOf != null).length,
    delays: derived.length,
    delayMs: derived.reduce((s, e) => s + e.ms, 0),
    compactions: kept.filter((e) => e.kind === "compaction").length,
    maxContext: Math.max(...kept.map((e) => number(e.context)), 0),
    tasks: tasks.length,
    prsCreated: kept.filter((e) => e.kind === "pr" && e.action === "create")
      .length,
    commits: kept.filter((e) => e.kind === "commit").length,
  };
  const lastEdit = Math.max(
    ...kept.filter((e) => e.kind === "edit").map((e) => e.seq),
    -1,
  );
  const verified = kept.some(
    (e) => e.kind === "verify" && !e.err && e.seq > lastEdit,
  );
  const states = [...finished.values()];
  const outcome = states.some((v) => ["failed", "error"].includes(v))
    ? "unresolved_errors"
    : states.some((v) => ["cancelled", "interrupted"].includes(v))
      ? "interrupted"
      : finished.size < starts.size
        ? "incomplete"
        : verified
          ? "verified"
          : "completed";
  for (const a of agents) {
    const mine = kept.filter((e) => e.agent === a.id);
    a.start = mine[0]?.t || 0;
    a.end = mine.at(-1)?.t || duration;
    a.calls = mine.filter((e) => !nonCalls.has(e.kind)).length;
    a.requests = requestsKnown
      ? mine.filter((e) => e.kind === "llm").length
      : null;
    a.tokens = usageKnown.has(a.id)
      ? mine
          .filter((e) => e.kind === "llm")
          .reduce((s, e) => s + e.in + e.out + e.cr + e.cw, 0)
      : null;
    a.cost = costKnown.has(a.id)
      ? mine.reduce((s, e) => s + number(e.cost), 0)
      : null;
  }
  return {
    schema: "agentplay/v1",
    session: {
      id,
      title,
      agentTool: multi ? "lumo-team" : first.agentId,
      startedAt: new Date(t0).toISOString(),
      durationMs: duration,
      models: [
        ...new Set(
          [...starts.values()]
            .map((s) => s.model)
            .concat(llm.map((e) => e.model))
            .filter(Boolean),
        ),
      ],
      pathMode,
      truncated: totalEvents > 20000,
      outcome,
      role: "root",
      source,
      timingApproximate: approximate,
      usagePartial:
        usageKnown.size > 0 &&
        usageKnown.size < (multi ? agents.length - 1 : agents.length),
    },
    totals,
    repos: repos.map(({ _root, ...repo }) => repo),
    files,
    agents,
    events: kept,
    tasks,
    prs: [],
  };
}
