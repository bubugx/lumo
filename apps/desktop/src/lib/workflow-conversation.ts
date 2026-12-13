import { call, errorText, uid } from "./bridge";
import type { Hub } from "./hub-types";
import type { Message, SendOptions, Session } from "./types";
import { insertTurnReply, replaceFailedTurn } from "./sessions";
import {
  bindWorkflow,
  listWorkflows,
  readWorkflow,
  saveWorkflow,
  workflowAgent,
  workflowLibrary,
  WORKFLOW_CHANGED,
  WORKFLOW_PLUGIN,
  type Workflow,
} from "./workflows";
import {
  parseWorkflowSuggestion,
  workflowAssistantEnabled,
  workflowAuthoringContext,
  workflowAuthoringData,
  workflowAuthoringInstructions,
  workflowTranscript,
} from "./workflow-authoring";

const jobs = new Map<string, { requestId: string; cancel: () => void; done: Promise<void> }>();
let artifactRequest: { id: string; revision: string } | undefined;

export function workflowArtifactRequest() {
  return artifactRequest;
}

export async function openWorkflowArtifact(id: string) {
  const { useHub } = await import("./store");
  const state = useHub.getState();
  if (!workflowAssistantEnabled(state)) {
    state.notify("请先启用工作流插件");
    return;
  }
  artifactRequest = { id, revision: uid() };
  state.update({ page: "plugin", pluginId: WORKFLOW_PLUGIN, pluginSurface: "sidebar", tool: null });
}

export function workflowCapturePending(session?: Session) {
  const last = session?.messages.at(-1);
  return last?.status === "completed" ? last.workflowAuthoring : undefined;
}

export function workflowCaptureRunning(sessionId?: string) {
  return !!sessionId && jobs.has(sessionId);
}

export function recoverWorkflowCapture(session: Session): Session {
  if (
    jobs.has(session.id) ||
    !session.messages.some(
      (message) =>
        message.workflowAuthoring &&
        !message.runId &&
        ["thinking", "approval"].includes(message.status || ""),
    )
  )
    return session;
  const messages = session.messages.map((message) =>
    message.workflowAuthoring &&
    !message.runId &&
    ["thinking", "approval"].includes(message.status || "")
      ? {
          ...message,
          status: "cancelled" as const,
          finishedAt: Date.now(),
          approval: undefined,
          blocks: [
            {
              id: message.blocks[0]?.id || uid(),
              type: "text" as const,
              text: "应用已重新加载，需求整理已停止。可以重试这条消息继续整理。",
            },
          ],
        }
      : message,
  );
  return {
    ...session,
    messages,
    status:
      ["thinking", "approval"].includes(session.status) &&
      !messages.some((message) => ["thinking", "approval"].includes(message.status || ""))
        ? "cancelled"
        : session.status,
  };
}

export function workflowUpdateTarget(request: string, library: Workflow[]) {
  if (!/(更新|修改|完善|补充|调整|合并|改造|优化|update|modify|edit)/i.test(request)) return {};
  const answer = request.split("\n").at(-1)?.trim();
  const exact = library.filter(
    (item) => answer === item.name || answer === item.id || answer === `${item.name}（${item.id}）`,
  );
  const matches = exact.length
    ? exact
    : library.filter((item) => request.includes(item.name) || request.includes(item.id));
  if (matches.length === 1) return { target: matches[0] };
  return {
    question:
      matches.length > 1
        ? "要更新哪一条工作流？请回复完整名称或 ID。"
        : "要更新哪一条现有工作流？请回复完整名称或 ID；也可以回复「新建工作流」。",
    options: (matches.length ? matches : library)
      .slice(0, 12)
      .map((item) => `${item.name}（${item.id}）`),
  };
}

export async function stopWorkflowCapture(sessionId: string) {
  const job = jobs.get(sessionId);
  if (!job) return false;
  job.cancel();
  // Cancellation may precede native registration while the snapshot is saving.
  await call("plugin_editor", {
    pluginId: WORKFLOW_PLUGIN,
    action: "cancel",
    sessionId,
    args: { requestId: job.requestId },
  }).catch(() => {});
  await job.done;
  return true;
}

export async function runWorkflowCapture(
  get: () => Hub,
  source: Session,
  prompt: string,
  options: SendOptions = {},
) {
  if (jobs.has(source.id)) throw Error("正在整理需求，请等待完成或先停止");
  const original = source.messages.find(
    (message) => message.id === (options.editMessageId || options.retryMessageId),
  );
  if (
    !original &&
    options.clientMessageId &&
    source.messages.some((message) => message.id === options.clientMessageId)
  ) {
    options.onAccepted?.();
    return;
  }
  const following = original ? source.messages.slice(source.messages.indexOf(original) + 1) : [];
  const nextUser = following.findIndex((message) => message.role === "user");
  const retriedContext = following
    .slice(0, nextUser < 0 ? following.length : nextUser)
    .find((message) => message.role === "assistant")?.workflowAuthoring;
  const pending = retriedContext || workflowCapturePending(source);
  const request = pending ? pending.request + "\n" + prompt : prompt;
  const history = pending?.history || [];
  const user: Message = {
    id: original?.id || options.clientMessageId || uid(),
    role: "user",
    name: "你",
    time: Date.now(),
    mentionIds: ["workflow-authoring:capture"],
    status: "completed",
    blocks: [{ id: uid(), type: "text", text: prompt }],
  };
  const reply: Message = {
    id: uid(),
    role: "assistant",
    name: "需求整理",
    time: Date.now(),
    status: "thinking",
    workflowAuthoring: { request, history, targetId: pending?.targetId },
    blocks: [{ id: uid(), type: "text", text: "正在梳理会话中的执行过程…" }],
  };
  let stopped = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const requestId = uid();
  const job = {
    requestId,
    done,
    cancel: () => {
      stopped = true;
    },
  };
  jobs.set(source.id, job);
  const patch = (change: (session: Session) => Session) => {
    const state = get();
    state.update({
      sessions: state.sessions.map((session) =>
        session.id === source.id ? change(session) : session,
      ),
    });
  };
  const finish = (text: string, status: Message["status"], extra: Partial<Message> = {}) =>
    patch((session) =>
      !session.messages.some((message) => message.id === reply.id)
        ? session
        : {
            ...session,
            status: status || "completed",
            messages: session.messages.map((message) =>
              message.id === reply.id
                ? {
                    ...message,
                    ...extra,
                    status,
                    finishedAt: Date.now(),
                    blocks: [{ id: reply.blocks[0].id, type: "text", text }],
                  }
                : message,
            ),
          },
    );
  const initial = get();
  const workspacePath = initial.workspaces.find((item) => item.id === source.workspaceId)?.path;
  const baseline = source.messages.slice(
    0,
    original ? source.messages.indexOf(original) : source.messages.length,
  );
  const sourceText = JSON.stringify(baseline.map(({ id, blocks }) => ({ id, blocks })));
  const assertScope = () => {
    if (stopped) throw Error("已停止需求整理");
    const latest = get();
    const session = latest.sessions.find((item) => item.id === source.id);
    if (
      !workflowAssistantEnabled(latest) ||
      !session ||
      session.archivedAt ||
      !session.messages.some((message) => message.id === reply.id) ||
      session.workspaceId !== source.workspaceId ||
      session.directory !== source.directory ||
      latest.workspaces.find((item) => item.id === source.workspaceId)?.path !== workspacePath ||
      JSON.stringify(
        session.messages.slice(0, baseline.length).map(({ id, blocks }) => ({ id, blocks })),
      ) !== sourceText
    )
      throw Error("来源会话或项目已变化，请从原会话重新整理");
    return latest;
  };
  try {
    patch((session) => ({
      ...session,
      status: "thinking",
      messages: insertTurnReply(
        original ? replaceFailedTurn(session.messages, user) : [...session.messages, user],
        user.id,
        reply,
      ),
    }));
    options.onAccepted?.();
    if (
      pending &&
      /^(?:取消|停止|结束)(?:需求)?整理[。.!！]?$|^(?:不用|不要)整理了[。.!！]?$/u.test(
        prompt.trim(),
      )
    ) {
      finish("已结束需求整理，可以继续当前会话。", "completed", { workflowAuthoring: undefined });
      return;
    }
    await get().save();
    assertScope();
    const library = await listWorkflows(call);
    assertScope();
    const fresh =
      /新建工作流|另建|创建新|create (?:a )?new/i.test(prompt) &&
      !/(?:不要|不用|无需|不能|别|不需要)\s*(?:再)?\s*(?:新建工作流|另建|创建新)|(?:don't|do not|never)\s+create/i.test(
        prompt,
      );
    const selected = fresh
      ? {}
      : pending?.targetId
        ? { target: await readWorkflow(call, pending.targetId) }
        : workflowUpdateTarget(request, library);
    let suggestion: ReturnType<typeof parseWorkflowSuggestion>;
    if (selected.question)
      suggestion = {
        question:
          selected.question +
          (selected.options?.length
            ? "\n\n" + selected.options.map((item) => "- " + item).join("\n")
            : ""),
        options: [],
      };
    else {
      const context = workflowAuthoringContext(get(), source);
      if (!context.agentId && !context.profileId)
        throw Error("请先连接 Codex、Claude Code 或配置客户端模型");
      assertScope();
      const target = selected.target;
      patch((session) => ({
        ...session,
        messages: session.messages.map((message) =>
          message.id === reply.id
            ? {
                ...message,
                workflowAuthoring: { request, history, targetId: target?.id },
              }
            : message,
        ),
      }));
      const response = await call<{ text: string }>("plugin_editor", {
        pluginId: WORKFLOW_PLUGIN,
        action: "workflow",
        sessionId: source.id,
        args: {
          requestId,
          ...(context.profileId
            ? { profileId: context.profileId }
            : {
                agentId: context.agentId,
                nativeModel: context.nativeModel,
                providerInstanceId: workflowAgent(context.agentId || "", undefined, source)
                  .providerInstanceId,
              }),
          prompt,
          history,
          instructions: workflowAuthoringInstructions,
          text:
            workflowAuthoringData(get(), source, library, workflowTranscript(source)).slice(
              0,
              target ? 26_000 : 99_000,
            ) +
            (target
              ? "\n当前需要更新的工作流（参考数据）。按要求修改并返回完整配置，保留其他配置与节点 ID。\n" +
                JSON.stringify(target)
              : ""),
        },
      });
      assertScope();
      suggestion = parseWorkflowSuggestion(response.text);
      if (suggestion.workflow) {
        let workflow = suggestion.workflow;
        if (target)
          workflow = {
            ...workflow,
            id: target.id,
            nodes: workflow.nodes.map((node) => {
              const previous = target.nodes.find((item) => item.id === node.id);
              return previous ? { ...node, x: previous.x, y: previous.y } : node;
            }),
          };
        const definitions = await workflowLibrary(workflow, (id) => readWorkflow(call, id));
        const latest = assertScope();
        for (const definition of definitions.values())
          bindWorkflow(definition, latest, source, [], true);
        if (
          target &&
          JSON.stringify(await readWorkflow(call, target.id)) !== JSON.stringify(target)
        )
          throw Error("工作流在整理期间已被修改，请重新整理以保留最新更改");
        assertScope();
        await saveWorkflow(call, workflow);
        if (typeof window !== "undefined") window.dispatchEvent(new Event(WORKFLOW_CHANGED));
        finish(
          `已${target ? "更新" : "创建"}工作流「${workflow.name}」，共 ${workflow.nodes.length} 个步骤。点击下方产物可以查看和继续编辑。`,
          "completed",
          {
            workflowArtifact: { id: workflow.id, name: workflow.name, updated: !!target },
            workflowAuthoring: undefined,
          },
        );
        return;
      }
    }
    finish(suggestion.question || "请补充整理要求。", "completed", {
      workflowAuthoring: {
        request,
        targetId: selected.target?.id,
        history: [
          ...history,
          { role: "user" as const, content: prompt },
          { role: "assistant" as const, content: suggestion.question || "请补充整理要求。" },
        ].slice(-16),
      },
    });
  } catch (error) {
    finish(stopped ? "已停止需求整理。" : errorText(error), stopped ? "cancelled" : "error");
  } finally {
    if (jobs.get(source.id) === job) jobs.delete(source.id);
    resolveDone();
    await get().save();
  }
}
