import { useEffect, useRef, useState } from "react";
import {
  ArrowUpLeft,
  GitBranch,
  Plus,
  GitPullRequest,
  Sparkles,
  UserRoundCheck,
  Workflow,
} from "lucide-react";
import { Button, MessageFeedback } from "@lumo/ui";
import {
  ComposerSurface,
  ComposerSendButton,
  ComposerAttachmentList,
  useComposerFiles,
  type ComposerFile,
} from "@lumo/ui/composer";
import { RichEditor, type RichEditorHandle } from "@lumo/ui/rich-editor";
import { composerFileHistory } from "@lumo/ui/composer-files";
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

type AssistantTurn = {
  role: "user" | "assistant";
  content: string;
  files?: ComposerFile[];
  options?: string[];
};

export function WorkflowAssistant({ context, draft, visible, onWorkflow }: any) {
  const source = context.source;
  const agents = context.agents || [];
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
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
  const current = useRef<string | null>(null);
  const submitted = useRef<{ value: string; files: ComposerFile[] } | null>(null);
  const [pendingTurn, setPendingTurn] = useState<{ content: string; files: ComposerFile[] } | null>(
    null,
  );
  const inputRef = useRef<RichEditorHandle>(null);
  const { files, setFiles, importing, addFiles, pickFiles, fileInput } = useComposerFiles(setError);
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
    if (visible) inputRef.current?.focus();
  }, [visible]);

  function restoreSubmitted() {
    const previous = submitted.current;
    submitted.current = null;
    if (!previous) return;
    setInput((draft) =>
      draft.trim() ? [previous.value, draft].filter(Boolean).join("\n\n") : previous.value,
    );
    setFiles((draft) => [...previous.files, ...draft]);
  }

  async function send(value: string) {
    const prompt = value.trim() || (files.length ? "请根据附件中的内容创建或修改当前工作流。" : "");
    if (!prompt || !hasModel || current.current || importing) return;
    if (prompt.length > 8000) {
      setError("编排要求不能超过 8000 字，请缩短后重试。");
      return;
    }
    const requestId = crypto.randomUUID();
    current.current = requestId;
    submitted.current = { value, files };
    setPendingTurn({ content: prompt, files });
    setInput("");
    setFiles([]);
    setPhase("thinking");
    setError("");
    try {
      const wireFiles = (files: ComposerFile[] = []) =>
        files.map(({ name, data }) => ({ name, data }));
      const history = composerFileHistory(
        turns.length > 16 ? [...turns.slice(0, 2), ...turns.slice(-14)] : turns,
        files,
      ).map(({ role, content, files }) => ({ role, content, files: wireFiles(files) }));
      const sourceId = generatedFromSource.current ? undefined : source?.id;
      const result = await invoke<any>("workflow.generate", {
        requestId,
        ...(profileId ? { profileId } : { agentId, nativeModel }),
        prompt,
        files: wireFiles(files),
        history,
        sourceId,
        draft: sourceId ? undefined : draft,
      });
      if (current.current !== requestId) return;
      submitted.current = null;
      setTurns((previous) => [
        ...previous,
        { role: "user", content: prompt, files },
        result.workflow
          ? { role: "assistant", content: "已更新画布：" + result.workflow.name }
          : { role: "assistant", content: result.question, options: result.options },
      ]);
      if (result.workflow) {
        generatedFromSource.current = true;
        onWorkflow(result.workflow);
      }
    } catch (cause) {
      if (current.current === requestId) {
        restoreSubmitted();
        setError(String(cause?.message || cause));
      }
    } finally {
      if (current.current === requestId) {
        current.current = null;
        setPendingTurn(null);
        setPhase("");
        requestAnimationFrame(() => inputRef.current?.focus());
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
    restoreSubmitted();
    setPendingTurn(null);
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
  const canSend =
    hasModel &&
    Boolean(input.trim() || files.length) &&
    !phase &&
    !importing &&
    input.trim().length <= 8000;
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
                    inputRef.current?.focus();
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
        {turns.map(({ role, content, files }, index) => (
          <article className={`assistant-turn ${role}`} key={index}>
            <strong>{role === "user" ? "你" : "编排助手"}</strong>
            <p>{content}</p>
            <ComposerAttachmentList attachments={files || []} />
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
              <p>{pendingTurn?.content}</p>
              <ComposerAttachmentList attachments={pendingTurn?.files || []} />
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
        {error && <MessageFeedback>{error}</MessageFeedback>}
        {!hasModel && <p role="status">请先连接 Codex、Claude Code 或配置客户端模型。</p>}
        {activeAgent && !activeCatalog && <p role="status">正在读取 {activeAgent.name} 的模型…</p>}
        {activeCatalog?.failed && (
          <p role="status">暂时无法读取模型列表，可以使用 Agent 默认模型。</p>
        )}
        <ComposerSurface className="assistant-composer" onFiles={addFiles}>
          {fileInput}
          <ComposerAttachmentList
            attachments={files}
            importing={importing}
            onRemove={(id) => setFiles((files) => files.filter((file) => file.id !== id))}
          />
          <RichEditor
            ref={inputRef}
            value={input}
            label={inputLabel}
            scope={visible}
            onChange={setInput}
            resources={context.references || []}
            fileActionsOnly
            onAdd={() => pickFiles()}
            onFiles={addFiles}
            onSubmit={() => {
              if (canSend) void send(input);
            }}
            placeholder={
              phase
                ? "继续输入，完成后可发送…"
                : turns.length
                  ? "继续对话…"
                  : "描述流程，或粘贴、拖入图片…"
            }
          />
          {input.trim().length > 8000 && (
            <p className="assistant-input-error" role="alert">
              编排要求不能超过 8000 字，请缩短后重试。
            </p>
          )}
          <footer>
            <Button
              type="button"
              className="assistant-attach"
              aria-label="添加文件或图片"
              title="添加文件或图片"
              onClick={pickFiles}
            >
              <Plus size={18} aria-hidden="true" />
            </Button>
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
            {phase && (
              <ComposerSendButton
                busy
                className="primary assistant-send"
                aria-label="停止生成"
                title="停止生成"
                onClick={stop}
              />
            )}
            {!phase && (
              <ComposerSendButton
                type="submit"
                className="primary assistant-send"
                aria-label="发送给 Agent"
                title="发送给 Agent"
                disabled={!canSend}
              />
            )}
          </footer>
        </ComposerSurface>
      </form>
    </section>
  );
}
