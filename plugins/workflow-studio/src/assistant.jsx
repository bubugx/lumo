import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Sparkles, Workflow } from "lucide-react";
import { Button, Textarea } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { invoke, on } from "@lumo/plugin-sdk";

export function WorkflowAssistant({ context, source, onClose, onWorkflow }) {
  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState(source?.request || "");
  const [profileId, setProfileId] = useState(context.profileId || "");
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const current = useRef(null);
  const inputRef = useRef(null);
  const log = useRef(null);
  const autoStarted = useRef(false);

  useEffect(() => {
    const unsubscribe = on("workflow.generation.delta", event => {
      if (event.requestId === current.current && event.active) setPhase("receiving");
    });
    return () => {
      unsubscribe();
      if (current.current) void invoke("workflow.cancelGeneration", { requestId: current.current }).catch(() => {});
      current.current = null;
    };
  }, []);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns.length]);

  useEffect(() => {
    if (!source) inputRef.current?.focus();
  }, [source]);

  async function send(value) {
    const prompt = value.trim();
    if (!prompt || !profileId || current.current) return;
    const requestId = crypto.randomUUID();
    current.current = requestId;
    setPhase("thinking");
    setError("");
    setInput(value);
    try {
      const history = (turns.length > 16 ? [...turns.slice(0, 2), ...turns.slice(-14)] : turns)
        .map(({ role, content }) => ({ role, content }));
      const result = await invoke("workflow.generate", { requestId, profileId, prompt, history, sourceId: source?.id });
      if (current.current !== requestId) return;
      if (result.workflow) {
        current.current = null;
        setPhase("");
        onWorkflow(result.workflow);
        return;
      }
      setTurns(previous => [...previous, { role: "user", content: prompt },
        { role: "assistant", content: result.question, options: result.options }]);
      setInput("");
    } catch (cause) {
      if (current.current === requestId) setError(String(cause?.message || cause));
    } finally {
      if (current.current === requestId) {
        current.current = null;
        setPhase("");
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
  }

  useEffect(() => {
    if (!source || autoStarted.current || !profileId) return;
    autoStarted.current = true;
    void send(source.request);
  }, [source, profileId]);

  function stop() {
    const requestId = current.current;
    current.current = null;
    setPhase("");
    if (requestId) void invoke("workflow.cancelGeneration", { requestId }).catch(() => {});
  }

  const canSend = Boolean(profileId && input.trim() && !phase);
  const question = turns.at(-1);
  return <section className="workflow-assistant" aria-labelledby="workflow-assistant-title">
    <header className="assistant-header">
      <Button type="button" className="secondary" onClick={() => { stop(); onClose(); }}><ArrowLeft size={16}/>工作流列表</Button>
      <div>
        <h2 id="workflow-assistant-title">{source ? "需求整理" : "Agent 编排"}</h2>
        <p>{source ? `来源会话 · ${source.name}` : "描述想复用的流程，Agent 会补问关键细节并生成可编辑的工作流。"}</p>
      </div>
    </header>
    <div className="assistant-log" ref={log} role="log" aria-label="编排对话">
      {turns.map(({ role, content }, index) => <article className={`assistant-turn ${role}`} key={index}>
        <strong>{role === "user" ? "你" : "编排助手"}</strong><p>{content}</p>
      </article>)}
      {question?.options?.length > 0 && <div className="assistant-suggestions">
        {question.options.map(option => <Button key={option} type="button" className="secondary" disabled={Boolean(phase)}
          onClick={() => void send(option)}>{option}</Button>)}
      </div>}
      {phase && <div className="assistant-construction" role="status">
        <div className="assistant-diagram" aria-hidden="true">
          <span><Sparkles size={16}/></span><i/><span><Workflow size={16}/></span><i/><span><Workflow size={16}/></span>
        </div>
        <p>{phase === "thinking" ? (source ? "正在梳理会话中的执行过程…" : "正在梳理流程与关键条件…") : "正在接收 Agent 的编排结果…"}</p>
      </div>}
    </div>
    <form className="assistant-form" onSubmit={event => { event.preventDefault(); void send(input); }}>
      {error && <p className="assistant-error" role="alert">{error}</p>}
      {!context.profiles.length && <p role="status">请在「模型」中配置客户端模型和 API 密钥，再打开编排助手。</p>}
      <label className="field"><span>{turns.length ? "回答编排助手" : source ? "整理范围" : "你想配置怎样的工作流？"}</span>
        <Textarea ref={inputRef} rows={3} maxLength={8000} value={input} disabled={Boolean(phase)}
          onChange={event => setInput(event.target.value)}
          placeholder={turns.length ? "也可以直接输入自己的答案" : "例如：先整理需求并让用户确认，再实现、测试和交付。"}
          onKeyDown={event => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing && canSend) {
              event.preventDefault();
              void send(input);
            }
          }}/>
      </label>
      <footer>
        {context.profiles.length > 0 && <Select label="编排模型" value={profileId}
          options={context.profiles.map(profile => ({ value: profile.id, label: profile.name }))}
          disabled={Boolean(phase)} onValueChange={setProfileId}/>}
        {phase ? <Button type="button" className="secondary" onClick={stop}>停止生成</Button>
          : <Button type="submit" className="primary" disabled={!canSend}><ArrowUp size={15}/>{turns.length ? "提交回答" : "发送给 Agent"}</Button>}
      </footer>
    </form>
  </section>;
}
