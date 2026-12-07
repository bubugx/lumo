import { Button, Textarea } from "@lumo/ui";
import { MessageCircleQuestion } from "lucide-react";
import { useId, useState } from "react";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { WorkflowQuestion as Question } from "../lib/workflows";
import "../question-interaction.css";

export function WorkflowQuestion({ sessionId, question }: { sessionId: string; question: Question }) {
  const field = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const confirm = question.mode === "confirm";

  function respond(approved?: boolean) {
    try {
      useHub.getState().answerWorkflow(sessionId, question.id, { text, approved });
    } catch (error) {
      setError(errorText(error));
    }
  }

  return <form className="team-decision workflow-question" aria-label="工作流询问用户" onSubmit={event => {
    event.preventDefault();
    respond(confirm ? true : undefined);
  }}>
    <header className="decision-header">
      <span className="decision-icon"><MessageCircleQuestion size={18} aria-hidden="true"/></span>
      <div className="decision-heading">
        <strong>{question.nodeName}</strong>
        <span>{question.workflowName}</span>
      </div>
      <span className="decision-status" role="status">{confirm ? "等待确认" : "等待回答"}</span>
    </header>
    <div className="decision-body">
      <p className="decision-question">{question.prompt}</p>
      <label className="decision-note" htmlFor={field}>
        {confirm ? "补充说明（可选）" : "你的回答"}
        <Textarea id={field} value={text} rows={3} maxLength={12000} required={!confirm} onChange={event => setText(event.target.value)}/>
      </label>
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="decision-footer">
      <Button type="button" className="secondary" onClick={() => void useHub.getState().stop(sessionId)}>停止流程</Button>
      {confirm && <Button type="button" className="secondary" onClick={() => respond(false)}>拒绝执行</Button>}
      <Button type="submit" className="primary" disabled={!confirm && !text.trim()}>{confirm ? "确认执行" : "提交回答"}</Button>
    </footer>
  </form>;
}
