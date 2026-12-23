import type { Role, Status, TeamRun, TeamTask } from "./types";
import { validTeamConcurrency } from "./team-concurrency";

/** Metadata for display only: partial drafts never authorize task dispatch. */
export function teamControlProgress(text: string) {
  const start = text.lastIndexOf("<lumo-team>");
  if (start < 0) return undefined;
  const body = text.slice(start + "<lumo-team>".length);
  const count = (key: string) => {
    const match = new RegExp(`"${key}"\\s*:\\s*\\[`).exec(body);
    if (!match) return 0;
    let depth = 0,
      quoted = false,
      escaped = false,
      total = 0;
    for (let i = match.index + match[0].length; i < body.length; i++) {
      const char = body[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{" || char === "[") depth++;
      else if (char === "}" || char === "]") {
        if (char === "]" && depth === 0) break;
        depth--;
        if (char === "}" && depth === 0) total++;
      }
    }
    return total;
  };
  return {
    tasks: count("tasks"),
    requirements: count("requirements"),
    closed: body.includes("</lumo-team>"),
  };
}

export { visibleTeamText, visibleTeamBlocks } from "./team-control";
type Directive = {
  tasks: TeamTask[];
  state: "continue" | "complete" | "waiting";
  reason?: string;
};
export function teamDirective(text: string, run: TeamRun, roles: Role[]): Directive {
  // Match the host: a corrected final item supersedes an abandoned draft.
  // An invalid/incomplete final control must never resurrect an older plan.
  const start = text.lastIndexOf("<lumo-team>");
  const match = start < 0 ? null : text.slice(start).match(/^<lumo-team>([\s\S]*?)<\/lumo-team>/);
  if (!match) throw Error("成员没有返回协作安排");
  let value;
  try {
    value = JSON.parse(match[1]);
  } catch {
    throw Error("协作安排格式无效");
  }
  if (!value || typeof value !== "object" || !Array.isArray(value.tasks) || value.tasks.length > 32)
    throw Error("协作安排需要有效任务列表");
  if (!["continue", "complete", "waiting"].includes(value.state))
    throw Error("协作安排缺少处理状态");
  const existing = new Map(run.tasks.map((t) => [t.id, t]));
  const tasks: TeamTask[] = [];
  const ids = new Set(existing.keys());
  for (const item of value.tasks) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      !/^[\w-]{1,80}$/.test(item.id) ||
      item.id.startsWith("lumo-")
    )
      throw Error("协作任务编号无效");
    if (!roles.some((r) => r.id === item.roleId)) throw Error("协作安排引用了不可用的角色成员");
    if (
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.instruction !== "string" ||
      !item.instruction.trim()
    )
      throw Error("协作任务缺少内容");
    if (
      !Array.isArray(item.dependsOn) ||
      !item.dependsOn.every((id: unknown) => typeof id === "string")
    )
      throw Error("协作任务依赖无效");
    if (
      !Array.isArray(item.paths) ||
      !item.paths.every(
        (p: unknown) =>
          typeof p === "string" &&
          p.length < 300 &&
          !/^[/\\~]|^[a-zA-Z]:/.test(p) &&
          !p.split(/[/\\]/).includes(".."),
      )
    )
      throw Error("协作任务需要项目内的相对文件范围");
    if (!["read", "write"].includes(item.access)) throw Error("协作任务缺少读写范围");
    const task: TeamTask = {
      id: item.id,
      title: item.title.slice(0, 200),
      instruction: item.instruction.slice(0, 12000),
      roleId: item.roleId,
      dependsOn: [...new Set(item.dependsOn as string[])],
      paths: [...new Set(item.paths as string[])],
      access: item.access,
      phase: "work",
      status: "pending",
    };
    if (ids.has(task.id)) {
      const old = existing.get(task.id);
      if (
        old &&
        old.roleId === task.roleId &&
        old.instruction === task.instruction &&
        old.access === task.access &&
        JSON.stringify(old.paths) === JSON.stringify(task.paths) &&
        JSON.stringify(old.dependsOn) === JSON.stringify(task.dependsOn)
      )
        continue;
      throw Error("协作任务编号重复，请为新工作使用新编号");
    }
    ids.add(task.id);
    tasks.push(task);
  }
  const all = new Map([...run.tasks, ...tasks].map((t) => [t.id, t]));
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) throw Error("协作任务之间存在循环依赖");
    if (visited.has(id)) return;
    const task = all.get(id);
    if (!task) throw Error("协作任务引用了不存在的前置任务");
    visiting.add(id);
    task.dependsOn.forEach(visit);
    visiting.delete(id);
    visited.add(id);
  };
  tasks.forEach((t) => {
    if (
      t.dependsOn.some((id) =>
        ["superseded", "error", "cancelled"].includes(all.get(id)?.status || ""),
      )
    )
      throw Error("协作任务不能依赖已废弃或未成功的任务，请重新安排");
    visit(t.id);
  });
  return {
    tasks,
    state: value.state,
    reason: typeof value.reason === "string" ? value.reason.slice(0, 2000) : undefined,
  };
}

// Unknown scopes are exclusive. Two readers may run together; writers only
// overlap when their declared paths are disjoint. A native role thread is serial.
export function teamTasksConflict(a: TeamTask, b: TeamTask) {
  if (a.roleId === b.roleId) return true;
  if ([a, b].some((t) => t.access === "read" && ["plan", "coordinate"].includes(t.phase)))
    return false;
  if (a.access === "read" && b.access === "read") return false;
  if (!a.paths.length || !b.paths.length) return true;
  const root = (p: string) => {
    const path = p
      .split(/[\\/]/)
      .filter((part) => part && part !== ".")
      .join("/")
      .toLowerCase();
    // Match the native scheduler, including globs inside a filename.
    const wildcard = path.search(/[?*[{]/);
    if (wildcard >= 0) return path.slice(0, wildcard);
    return path ? path + "/" : "";
  };
  const left = a.paths.map(root);
  const right = b.paths.map(root);
  return left.some((x) => right.some((y) => x.startsWith(y) || y.startsWith(x)));
}
// Browser fallback. Compare plan order and a low-conflict order so a broad
// writer cannot needlessly serialize independent work. The host separately
// handles isolated Git workcopies and provider admission.
function readyBatch(run: TeamRun, active: number) {
  const policy = validTeamConcurrency(run.concurrency);
  const slots = policy?.mode === "custom" ? policy.limit - active : Infinity;
  if (slots <= 0) return [];
  const completed = new Set(run.tasks.filter((t) => t.status === "completed").map((t) => t.id));
  const running = run.tasks.filter((t) => t.status === "running");
  const pending = run.tasks.filter((t) => t.status === "pending");
  const unlocks = new Map<string, number>();
  const ready = pending.filter((t) => {
    const missing = t.dependsOn.filter((id) => !completed.has(id));
    if (missing.length === 1) unlocks.set(missing[0], (unlocks.get(missing[0]) ?? 0) + 1);
    return !missing.length && !running.some((other) => teamTasksConflict(t, other));
  });
  ready.sort((a, b) => (unlocks.get(b.id) ?? 0) - (unlocks.get(a.id) ?? 0));
  const pack = (tasks: TeamTask[]) => {
    const group: TeamTask[] = [];
    for (const task of tasks) {
      if (!group.some((other) => teamTasksConflict(task, other))) group.push(task);
      if (group.length === slots) break;
    }
    return group;
  };
  const priority = pack(ready);
  if (
    priority.length === slots ||
    priority.length === ready.length ||
    ready.every((t) => t.access === "read")
  )
    return priority;
  const counts = new Map<TeamTask, number>();
  for (const [i, task] of ready.entries()) {
    for (let j = i + 1; j < ready.length; j++) {
      if (!teamTasksConflict(task, ready[j])) continue;
      counts.set(task, (counts.get(task) ?? 0) + 1);
      counts.set(ready[j], (counts.get(ready[j]) ?? 0) + 1);
    }
  }
  const alternative = pack(ready.sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0)));
  return alternative.length > priority.length ? alternative : priority;
}
export function teamInstructions(run: TeamRun, task: TeamTask, roles: Role[]) {
  if (run.directed)
    return `用户明确点名由你直接处理，请自己完整回答并验证本次请求：${task.instruction}。不要转交其他角色，不要请求协调者代答，不要输出协作调度控制块。`;
  return `你在 Lumo 角色模式中自动协作。每个角色有独立任务上下文，共享同一个项目，用户最新补充优先。
团队成员（只能向这些 roleId 指派）：\n${roles.map((r) => `${r.id} · @${r.name}：${r.identity.slice(0, 240)}`).join("\n")}
当前任务清单：\n${run.tasks.map((t) => `${t.id} · ${t.status} · @${roles.find((r) => r.id === t.roleId)?.name || t.roleId} · ${t.title} · 前置:${t.dependsOn.join(",") || "无"}`).join("\n")}
本次职责：${task.phase === "plan" ? "作为协调者，分析用户需求并按成员职责拆分任务。简单问题可直接回答并完成。规划阶段不要修改文件。没有依赖的工作可并行；产品需求→架构→实现→测试等必须写明依赖。" : task.phase === "review" ? "作为协调者，根据共享记录检查实际交付和验证结果。仍有工作则继续分配，需要返工可用新编号交回对应成员。确实完成才输出 complete；需要用户信息则 waiting 并说明。复核阶段不要自行代替其他成员修改文件。" : `执行分配给你的任务：${task.title}\n${task.instruction}\n${task.access === "read" ? "本任务只读，请勿修改项目文件。" : `只修改此任务声明的文件范围：${task.paths.join("、") || "未限定（独占执行）"}。不要改其他成员负责的文件。`}`}
${task.phase !== "work" && task.instruction ? `当前安排要求：${task.instruction}` : ""}
请先输出面向用户的简洁结果、产物和验证证据；需要交接时可在正文 @成员说明分工。末尾必须附上以下控制块（应用会隐藏它）：
<lumo-team>{"state":"continue","tasks":[{"id":"unique-task-id","roleId":"成员ID","title":"简短任务名","instruction":"明确任务、交付和验收","dependsOn":[],"access":"read","paths":[]}]}</lumo-team>
state 可为 continue、complete、waiting；没有新任务时 tasks=[]。写文件使用 access=write，paths 声明项目内相对路径或目录；没有准确范围就 paths=[] 以串行执行。新任务 id 不要以 lumo- 开头；依赖只能引用清单内或本次新增的 id。已分配任务不要重复分配，返工用新 id 和具体修复说明。不要为了发言而发言，不需要固定讨论轮次。只有协调者复核可以确认整个任务完成，成员的 complete 仅表示自己的工作完成。`;
}
export interface TeamDriver {
  get(): TeamRun | undefined;
  update(fn: (run: TeamRun) => TeamRun): void;
  roles: Role[];
  uid(): string;
  execute(
    task: TeamTask,
    instructions: string,
  ): Promise<{ status: Status; text: string; messageId?: string }>;
  cancel(): Promise<void>;
}
export async function driveTeam(driver: TeamDriver) {
  const generation = driver.get()?.id;
  const current = () => {
    const run = driver.get();
    return run?.id === generation ? run : undefined;
  };
  const edit = (fn: (r: TeamRun) => TeamRun) => {
    if (current()) driver.update(fn);
  };
  const coordinator = (phase: "plan" | "review") => {
    const run = current()!;
    edit((r) => ({
      ...r,
      tasks: [
        ...r.tasks,
        {
          id: `lumo-${driver.uid()}`,
          title: phase === "plan" ? "整理需求与分工" : "复核交付与下一步",
          instruction: run.detail || "",
          roleId: r.coordinatorId,
          phase,
          access: "read",
          paths: [],
          dependsOn: [],
          status: "pending",
        },
      ],
    }));
  };
  if (!current()?.tasks.length) coordinator("plan");
  const active = new Map<
    string,
    Promise<{
      task: TeamTask;
      status: Status;
      text: string;
      messageId?: string;
      revision: number;
    }>
  >();
  let stalled = 0;
  while (current()?.status === "active") {
    let run = current()!;
    for (const task of readyBatch(run, active.size)) {
      if (current()?.status !== "active" || current()?.revision !== run.revision) break;
      edit((r) => ({
        ...r,
        tasks: r.tasks.map((t) => (t.id === task.id ? { ...t, status: "running" } : t)),
      }));
      const instructions = teamInstructions(current()!, task, driver.roles);
      const revision = current()!.revision || 0;
      active.set(
        task.id,
        driver
          .execute(task, instructions)
          .then((result) => ({ task, revision, ...result }))
          .catch((error) => ({
            task,
            revision,
            status: "error" as const,
            text: String(error),
          })),
      );
    }
    if (!active.size) {
      run = current()!;
      if (run.tasks.some((t) => t.status === "pending")) {
        edit((r) => ({
          ...r,
          status: "waiting",
          detail: "前置任务尚未完成，检查任务清单后继续。",
        }));
        break;
      }
      coordinator("review");
      continue;
    }
    const result = await Promise.race(active.values());
    active.delete(result.task.id);
    if (current()?.status !== "active") break;
    edit((r) => ({
      ...r,
      tasks: r.tasks.map((t) =>
        t.id === result.task.id
          ? {
              ...t,
              status:
                result.status === "completed"
                  ? "completed"
                  : result.status === "cancelled"
                    ? "cancelled"
                    : "error",
              messageId: result.messageId,
            }
          : t,
      ),
    }));
    if (result.status !== "completed") {
      edit((r) => ({
        ...r,
        status: result.status === "cancelled" ? "paused" : "error",
        detail: `${result.task.title}未完成，可检查执行过程后继续。`,
      }));
      break;
    }
    if (result.revision !== (current()!.revision || 0)) continue;
    if (current()!.directed) {
      if (!current()!.tasks.some((task) => ["pending", "running"].includes(task.status))) {
        edit((r) => ({ ...r, status: "complete", detail: undefined }));
        break;
      }
      continue;
    }
    try {
      const directive = teamDirective(result.text, current()!, driver.roles);
      edit((r) => ({ ...r, tasks: [...r.tasks, ...directive.tasks] }));
      if (directive.state === "waiting") {
        edit((r) => ({
          ...r,
          status: "waiting",
          detail: directive.reason || "团队需要补充信息，请在对话中回复后继续。",
        }));
        break;
      }
      const pending = current()!.tasks.some(
        (t) => t.status === "pending" || t.status === "running",
      );
      if (!pending && result.task.phase === "review" && directive.state === "complete") {
        edit((r) => ({ ...r, status: "complete", detail: directive.reason }));
        break;
      }
      if (directive.tasks.length) stalled = 0;
      else if (result.task.phase !== "work") {
        stalled++;
        edit((r) => ({
          ...r,
          detail: "没有新增工作；请根据实际结果确认完成或说明需要用户补充什么。",
        }));
      }
    } catch (error) {
      if (
        current()!.directed &&
        result.task.phase === "work" &&
        !result.text.includes("<lumo-team>") &&
        !current()!.tasks.some((t) => ["pending", "running"].includes(t.status))
      ) {
        edit((r) => ({ ...r, status: "complete" }));
        break;
      }
      stalled++;
      edit((r) => ({
        ...r,
        detail: `${String(error)}。请修正协作安排，并保留已完成任务。`,
      }));
    }
    if (stalled >= 3) {
      edit((r) => ({
        ...r,
        status: "waiting",
        detail: "连续未得到可执行的下一步，已保留结果。请补充要求或点击继续重试。",
      }));
      break;
    }
  }
  if (active.size) {
    await driver.cancel();
    await Promise.allSettled(active.values());
  }
}
