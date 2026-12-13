import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpLeft,
  GitBranch,
  GitPullRequest,
  Sparkles,
  Square,
  UserRoundCheck,
  Workflow,
} from "lucide-react";
import { Button, MessageFeedback, Textarea } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { invoke, on } from "@lumo/plugin-sdk";

const starterPrompts: any[] = [
  {
    label: "创建审核流程",
    detail: "初稿、审核与返工",
    icon: GitPullRequest,
    prompt: "创建一个审核流程：先生成初稿，再按验收标准审核，通过后交付，未通过则返工。",
  },
  {
    label: "并行执行并汇总",
    detail: "多项任务同时执行，完成后汇总",
    icon: GitBranch,
    prompt: "把资料收集和数据核对拆成并行节点，等两项都完成后再生成汇总报告。",
  },
  {
    label: "补充人工确认",
    detail: "在关键步骤等待你的确认",
    icon: UserRoundCheck,
    prompt: "在当前流程的最后一步前添加人工确认，通过时继续，拒绝时收集修改意见。",
  },
];

export function WorkflowAssistant({ context, draft, visible, onWorkflow }: any) {
  const source = context.source;
  const agents = context.agents || [];
  const [turns, setTurns] = useState<any>([]);
  const [input, setInput] = useState(source?.request || "");
  const [agentId, setAgentId] = useState(context.agentId || "");
  const [model, setModel] = useState(() =>
    context.profileId
      ? `custom:${context.profileId}`
      : context.nativeModel
        ? `native:${context.nativeModel}`
        : "",
  );
  const [catalog, setCatalog] = useState<any>(null);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const current = useRef<any>(null);
  const inputRef = useRef<any>(null);
  const log = useRef<any>(null);
  const autoStarted = useRef(false);
  const generatedFromSource = useRef(false);
  const profileId = model.startsWith("custom:") ? model.slice(7) : "";
  const nativeModel = model.startsWith("native:") ? model.slice(7) : undefined;
  const hasModel = Boolean(profileId || agentId);

  useEffect(() => {
    if (!agentId || !visible) return;
    let active = true;
    invoke<any>("workflow.models", { agentId }).then(
      (models) => {
        if (active) setCatalog({ agentId, models });
      },
      () => {
        if (active) setCatalog({ agentId, models: [], failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [agentId, visible]);

  useEffect(() => {
    const unsubscribe = on("workflow.generation.delta", (event) => {
      if (event.requestId === current.current && event.active) setPhase("receiving");
    });
    return () => {
      unsubscribe();
      if (current.current)
        void invoke<any>("workflow.cancelGeneration", { requestId: current.current }).catch(
          () => {},
        );
      current.current = null;
    };
  }, []);

  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns.length, phase, visible]);

  useEffect(() => {
    if (visible) inputRef.current?.focus({ preventScroll: true });
  }, [visible]);

  async function send(value) {
    const prompt = value.trim();
    if (!prompt || !hasModel || current.current) return;
    const requestId = crypto.randomUUID();
    current.current = requestId;
    setPhase("thinking");
    setError("");
    setInput(value);
    try {
      const history = (turns.length > 16 ? [...turns.slice(0, 2), ...turns.slice(-14)] : turns).map(
        ({ role, content }) => ({ role, content }),
      );
      const sourceId = generatedFromSource.current ? undefined : source?.id;
      const result = await invoke<any>("workflow.generate", {
        requestId,
        ...(profileId ? { profileId } : { agentId, nativeModel }),
        prompt,
        history,
        sourceId,
        draft: sourceId ? undefined : draft,
      });
      if (current.current !== requestId) return;
      if (result.workflow) {
        generatedFromSource.current = true;
        setTurns((previous) => [
          ...previous,
          { role: "user", content: prompt },
          { role: "assistant", content: "已更新画布：" + result.workflow.name },
        ]);
        setInput("");
        onWorkflow(result.workflow);
        return;
      }
      setTurns((previous) => [
        ...previous,
        { role: "user", content: prompt },
        { role: "assistant", content: result.question, options: result.options },
      ]);
      setInput("");
    } catch (cause) {
      if (current.current === requestId) setError(String(cause?.message || cause));
    } finally {
      if (current.current === requestId) {
        current.current = null;
        setPhase("");
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    }
  }

  useEffect(() => {
    if (!source || autoStarted.current || !hasModel) return;
    autoStarted.current = true;
    void send(source.request);
  }, [source, hasModel]);

  function stop() {
    const requestId = current.current;
    current.current = null;
    setPhase("");
    if (requestId) void invoke<any>("workflow.cancelGeneration", { requestId }).catch(() => {});
  }

  const activeAgent = agents.find((agent) => agent.id === agentId);
  const activeCatalog = catalog?.agentId === agentId ? catalog : null;
  const nativeModels = activeCatalog?.models || [];
  const defaultModel = nativeModels.find((model) => model.isDefault);
  const modelOptions = activeAgent
    ? [
        {
          value: "",
          label: defaultModel ? `自动 · ${defaultModel.name}` : "自动（Agent 默认）",
          group: activeAgent.name,
        },
        ...nativeModels.map((item) => ({
          value: `native:${item.id}`,
          label: item.name,
          group: activeAgent.name,
        })),
      ]
    : [];
  if (activeAgent && nativeModel && !nativeModels.some((item) => item.id === nativeModel)) {
    modelOptions.push({ value: model, label: nativeModel, group: activeAgent.name });
  }
  modelOptions.push(
    ...context.profiles.map((profile) => ({
      value: `custom:${profile.id}`,
      label: profile.name,
      group: "自定义模型",
    })),
  );
  const canSend = hasModel && Boolean(input.trim()) && !phase;
  const question = turns.at(-1);
  const inputLabel = turns.length ? "继续对话" : source ? "整理范围" : "描述要编排的工作流";
  return (
    <section className="workflow-assistant" aria-labelledby="workflow-assistant-title">
      <header className="assistant-header">
        <h2 id="workflow-assistant-title">{source ? "需求整理" : "Agent 编排"}</h2>
        {source && <p>来源会话 · {source.name}</p>}
      </header>
      <div className="assistant-log" ref={log} role="log" aria-label="编排对话">
        {!turns.length && !phase && !source && (
          <div className="assistant-empty">
            <h3>用对话编排工作流</h3>
            <p>描述目标与步骤，Agent 会将流程整理到画布。</p>
            <div className="assistant-starters" aria-label="预设提示词">
              {starterPrompts.map(({ label, detail, icon: Icon, prompt }) => (
                <Button
                  key={label}
                  type="button"
                  className="assistant-starter"
                  aria-label={label}
                  onClick={() => {
                    setInput(prompt);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <Icon size={17} strokeWidth={1.6} aria-hidden="true" />
                  <span>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </span>
                  <ArrowUpLeft className="starter-arrow" size={14} aria-hidden="true" />
                </Button>
              ))}
            </div>
          </div>
        )}
        {turns.map(({ role, content }, index) => (
          <article className={`assistant-turn ${role}`} key={index}>
            <strong>{role === "user" ? "你" : "编排助手"}</strong>
            <p>{content}</p>
          </article>
        ))}
        {!phase && question?.options?.length > 0 && (
          <div className="assistant-suggestions">
            {question.options.map((option) => (
              <Button
                key={option}
                type="button"
                className="secondary"
                onClick={() => void send(option)}
              >
                {option}
              </Button>
            ))}
          </div>
        )}
        {phase && (
          <>
            <article className="assistant-turn user">
              <strong>你</strong>
              <p>{input.trim()}</p>
            </article>
            <div className="assistant-construction" role="status">
              <div className="assistant-diagram" aria-hidden="true">
                <span>
                  <Sparkles size={16} />
                </span>
                <i />
                <span>
                  <Workflow size={16} />
                </span>
                <i />
                <span>
                  <Workflow size={16} />
                </span>
              </div>
              <p>
                {phase === "thinking"
                  ? source && !generatedFromSource.current
                    ? "正在梳理会话中的执行过程…"
                    : "正在梳理流程与关键条件…"
                  : "正在接收 Agent 的编排结果…"}
              </p>
            </div>
          </>
        )}
      </div>
      <form
        className="assistant-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
      >
        {error && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
        {!hasModel && <p role="status">请先连接 Codex、Claude Code 或配置客户端模型。</p>}
        {activeAgent && !activeCatalog && <p role="status">正在读取 {activeAgent.name} 的模型…</p>}
        {activeCatalog?.failed && (
          <p role="status">暂时无法读取模型列表，可以使用 Agent 默认模型。</p>
        )}
        <div className="assistant-composer">
          <Textarea
            ref={inputRef}
            rows={2}
            maxLength={8000}
            value={phase ? "" : input}
            disabled={Boolean(phase)}
            aria-label={inputLabel}
            onChange={(event) => setInput(event.target.value)}
            placeholder={turns.length ? "继续对话…" : "描述要创建或修改的流程…"}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                if (canSend) void send(input);
              }
            }}
          />
          <footer>
            <div className="assistant-models">
              {agents.length > 0 && (
                <Select
                  label="选择编排 Agent"
                  className="assistant-agent-select"
                  value={agentId}
                  options={agents.map((agent) => ({ value: agent.id, label: agent.name }))}
                  disabled={Boolean(phase)}
                  onValueChange={(next) => {
                    setAgentId(next);
                    setModel("");
                    setCatalog(null);
                  }}
                />
              )}
              {modelOptions.length > 0 && (
                <Select
                  label="编排模型"
                  className="assistant-model-select"
                  value={model}
                  options={modelOptions}
                  classes={{ menu: "assistant-model-menu" }}
                  disabled={Boolean(phase)}
                  onValueChange={setModel}
                />
              )}
            </div>
            {phase ? (
              <Button
                type="button"
                className="primary assistant-send"
                aria-label="停止生成"
                onClick={stop}
              >
                <Square size={13} />
              </Button>
            ) : (
              <Button
                type="submit"
                className="primary assistant-send"
                aria-label="发送给 Agent"
                disabled={!canSend}
              >
                <ArrowUp size={17} />
              </Button>
            )}
          </footer>
        </div>
      </form>
    </section>
  );
}
