import { getUiLocale, uiText } from "@lumo/ui/locale";
import { framesFor, labels } from "./model.ts";

const terminal = new Set(["completed", "error", "cancelled", "superseded"]);
const timestamp = (value) => (Number.isFinite(value) ? value : undefined);
export function durationLabel(ms) {
  if (ms === undefined) return "—";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return uiText("{0}秒", "{0}s", seconds);
  if (seconds < 3600)
    return uiText("{0}分{1}秒", "{0}m {1}s", Math.floor(seconds / 60), seconds % 60);
  return uiText(
    "{0}小时{1}分",
    "{0}h {1}m",
    Math.floor(seconds / 3600),
    Math.floor((seconds % 3600) / 60),
  );
}
export function timeLabel(at) {
  return at === undefined ? "—" : new Date(at).toLocaleTimeString(getUiLocale(), { hour12: false });
}

/** Host event times, capped by replay time. Repeated metadata frames cannot
 * restart a timer; paused/checkpoint attempts are counted as separate spans. */
export function timingFor(view, clock = Date.now()) {
  const now = view.historical ? (view.asOf ?? 0) : clock,
    frames = view.frames ?? framesFor(view),
    groups = new Map(),
    messages = new Map();
  for (const frame of frames) {
    if (timestamp(frame.at) === undefined || frame.at > now) continue;
    const list = groups.get(frame.taskId) || [];
    list.push(frame);
    groups.set(frame.taskId, list);
  }
  for (const message of view.messages || []) {
    if (!message.taskId || timestamp(message.time) === undefined || message.time > now) continue;
    const list = messages.get(message.taskId) || [];
    list.push(message);
    messages.set(message.taskId, list);
  }
  const result = new Map();
  for (const task of view.run?.tasks || []) {
    const events = (groups.get(task.id) || []).sort((a, b) => a.at - b.at),
      spans = [];
    let open, startedAt, endedAt;
    for (const event of events) {
      if (event.status === "running") {
        if (open === undefined) {
          open = event.at;
          startedAt ??= event.at;
        }
      } else if (open !== undefined) {
        spans.push([open, event.at]);
        open = undefined;
      }
      if (terminal.has(event.status)) {
        endedAt ??= event.at;
      } else endedAt = undefined;
    }
    if (startedAt === undefined) {
      for (const message of messages.get(task.id) || []) {
        startedAt = startedAt === undefined ? message.time : Math.min(startedAt, message.time);
        const end = timestamp(message.finishedAt);
        if (end !== undefined && end <= now) {
          spans.push([message.time, end]);
          endedAt = Math.max(endedAt ?? 0, end);
        } else if (task.status === "running") {
          open = message.time;
          endedAt = undefined;
        }
      }
    }
    if (open !== undefined) spans.push([open, now]);
    if (!terminal.has(task.status)) endedAt = undefined;
    const createdAt = events[0]?.at ?? startedAt;
    result.set(task.id, {
      startedAt,
      endedAt,
      createdAt,
      elapsedMs:
        startedAt === undefined
          ? undefined
          : spans.reduce((n, [start, end]) => n + Math.max(0, end - start), 0),
      waitMs:
        createdAt === undefined || startedAt !== undefined
          ? undefined
          : Math.max(0, now - createdAt),
      attempts: spans.length,
    });
  }
  return result;
}

/** Solid edges are scheduling dependencies; dashed edges are host-authored
 * assignment/context handoffs. Redundant shortcuts are hidden, preserving reachability. */
export function taskGraph(view) {
  const tasks = view.run?.tasks || [],
    byId = new Map<string, any>(tasks.map((t) => [t.id, t])),
    edges = new Map<string, { from: string; to: string; kind: string }>();
  let missing = 0;
  const add = (from, to, kind) => {
    if (from === to) return;
    if (!byId.has(from)) {
      missing++;
      return;
    }
    const key = from + "\0" + to;
    if (kind === "dependency" || !edges.has(key)) edges.set(key, { from, to, kind });
  };
  for (const task of tasks) {
    for (const from of task.handoffFrom || []) add(from, task.id, "handoff");
    for (const from of task.dependsOn || []) add(from, task.id, "dependency");
    missing +=
      Math.max(0, (task.dependencyCount || 0) - (task.dependsOn?.length || 0)) +
      Math.max(0, (task.handoffCount || 0) - (task.handoffFrom?.length || 0));
  }
  const outgoing = new Map<string, { from: string; to: string; kind: string }[]>(
      tasks.map((t) => [t.id, []]),
    ),
    incoming = new Map<string, { from: string; to: string; kind: string }[]>(
      tasks.map((t) => [t.id, []]),
    );
  for (const edge of edges.values()) {
    outgoing.get(edge.from).push(edge);
    incoming.get(edge.to).push(edge);
  }
  const indegree = new Map<string, number>(tasks.map((t) => [t.id, incoming.get(t.id).length])),
    ranks = new Map<string, number>(tasks.map((t) => [t.id, 0])),
    queue = tasks.filter((t) => !indegree.get(t.id)).map((t) => t.id),
    ordered = [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    ordered.push(id);
    for (const edge of outgoing.get(id)) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to), ranks.get(id) + 1));
      indegree.set(edge.to, indegree.get(edge.to) - 1);
      if (!indegree.get(edge.to)) queue.push(edge.to);
    }
  }
  const cyclic = ordered.length !== tasks.length;
  // Persisted malformed legacy graphs still render without looping or hanging.
  if (cyclic)
    for (const task of tasks)
      if (!ordered.includes(task.id)) {
        ranks.set(task.id, 0);
        ordered.push(task.id);
      }
  const hasOtherPath = (edge) => {
    const pending = outgoing
        .get(edge.from)
        .filter((e) => e !== edge)
        .map((e) => e.to),
      seen = new Set([edge.from]);
    while (pending.length) {
      const id = pending.pop();
      if (id === edge.to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...outgoing.get(id).map((e) => e.to));
    }
    return false;
  };
  const visible = [...edges.values()].filter(
    (edge) => !cyclic && (edge.kind === "dependency" || !hasOtherPath(edge)),
  );
  const columns = [];
  for (const task of tasks) {
    const rank = ranks.get(task.id);
    (columns[rank] ??= []).push(task);
  }
  const longEdges = visible.filter((e) => ranks.get(e.to) - ranks.get(e.from) > 1),
    width = 240,
    gapX = 76,
    height = 184,
    gapY = 28,
    pad = 24,
    top = pad + Math.min(12, longEdges.length) * 12,
    rows = Math.max(1, ...columns.map((c) => c?.length || 0)),
    contentHeight = rows * height + (rows - 1) * gapY,
    canvasHeight = top + contentHeight + pad;
  const nodes = columns.flatMap((items, rank) => {
    const columnHeight = items.length * height + (items.length - 1) * gapY;
    return items.map((task, row) => ({
      ...task,
      x: pad + rank * (width + gapX),
      y: top + (contentHeight - columnHeight) / 2 + row * (height + gapY),
      width,
      height,
      rank,
    }));
  });
  const positions = new Map<string, any>(nodes.map((n) => [n.id, n]));
  return {
    nodes,
    cyclic,
    missing,
    width: Math.max(
      width + pad * 2,
      pad * 2 + columns.length * width + Math.max(0, columns.length - 1) * gapX,
    ),
    height: canvasHeight,
    edges: visible.map((edge) => {
      const a = positions.get(edge.from),
        b = positions.get(edge.to),
        x = a.x + width,
        y = a.y + height / 2,
        endX = b.x,
        endY = b.y + height / 2,
        mid = x + (endX - x) / 2,
        long = longEdges.indexOf(edge),
        path =
          long < 0
            ? `M ${x} ${y} H ${mid} V ${endY} H ${endX - 8}`
            : `M ${x} ${y} H ${x + 20} V ${pad + (long % 12) * 12} H ${endX - 20} V ${endY} H ${endX - 8}`;
      return { ...edge, id: edge.from + "→" + edge.to, path, targetStatus: b.status };
    }),
  };
}
const phaseLabels = {
  get plan() {
    return uiText("正在规划分工", "Planning assignments");
  },
  get work() {
    return uiText("成员执行中", "Team running");
  },
  get coordinate() {
    return uiText("正在汇总交付", "Combining deliverables");
  },
  get review() {
    return uiText("正在复核交付", "Reviewing deliverables");
  },
  get deliver() {
    return uiText("正在交付结果", "Delivering results");
  },
};

export function pipelineSummary(view, timings, clock = Date.now()) {
  const run = view.run;
  const tasks = (run?.tasks || []).filter((task) => task.status !== "superseded");
  const work = tasks.filter((task) => task.phase === "work");
  const completed = tasks.filter((task) => task.status === "completed").length;
  const running = tasks.filter((task) => task.status === "running");
  const allCompleted = completed === tasks.length;
  const awaitingNextRun = run?.status === "active" && Number.isFinite(run.nextRun) && allCompleted;
  const complete =
    !view.historical && allCompleted && (run?.status === "complete" || awaitingNextRun);
  const current = running[0] || tasks.find((task) => task.status === "pending");
  const phase = awaitingNextRun
    ? uiText("本轮完成 · 等待下一轮", "Run complete · Waiting for the next run")
    : run?.status === "active"
      ? phaseLabels[current?.phase] ||
        (work.length
          ? uiText("正在确认后续阶段", "Confirming the next stage")
          : uiText("正在准备分工", "Preparing assignments"))
      : labels[run?.status] || uiText("等待开工", "Waiting to start");

  // Dispatch can add tasks after every known task has finished. Show the
  // transition state in this gap and reserve 100% for the host's terminal state.
  const percent = complete
    ? 100
    : !allCompleted
      ? Math.floor((completed * 100) / tasks.length)
      : undefined;
  const values = [...timings.values()];
  const starts = values.map((t) => t.startedAt).filter((t) => t !== undefined);
  const ends = values.map((t) => t.endedAt).filter((t) => t !== undefined);
  const start = starts.length ? Math.min(...starts) : undefined;
  const knownEnd =
    tasks.length > 0 && tasks.every((task) => timings.get(task.id)?.endedAt !== undefined);
  const end = view.historical
    ? view.asOf
    : run?.status === "complete" || awaitingNextRun
      ? knownEnd
        ? Math.max(...ends)
        : undefined
      : clock;
  return {
    workTotal: work.length,
    workCompleted: work.filter((task) => task.status === "completed").length,
    planningOnly: work.length === 0,
    total: tasks.length,
    completed,
    running: running.length,
    percent,
    phase,
    awaitingNextRun,
    elapsedMs: start === undefined || end === undefined ? undefined : Math.max(0, end - start),
  };
}
