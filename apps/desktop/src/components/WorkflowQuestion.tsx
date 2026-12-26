import { t as translate } from "../lib/i18n";
import { MessageFeedback, Button, Textarea } from "@lumo/ui";
import { MessageCircleQuestion } from "lucide-react";
import { useId, useState } from "react";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { WorkflowQuestion as Question } from "../lib/workflows";
import "../question-interaction.less";

export function WorkflowQuestion({
  sessionId,
  question,
}: {
  sessionId: string;
  question: Question;
}) {
  const field = useId();
  const [text, setText] = useState("");
  const [choiceIds, setChoiceIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const confirm = question.mode === "confirm";
  const multiple = question.mode === "multiple";
  const ready = question.choices ? choiceIds.length > 0 : confirm || !!text.trim();

  function respond(approved?: boolean) {
    try {
      useHub.getState().answerWorkflow(sessionId, question.id, { text, approved, choiceIds });
    } catch (error) {
      setError(errorText(error));
    }
  }

  return (
    <form
      className="team-decision workflow-question"
      aria-label={translate("工作流询问用户", "Workstream Query User")}
      onSubmit={(event) => {
        event.preventDefault();
        respond(confirm ? true : undefined);
      }}
    >
      <header className="decision-header">
        <span className="decision-icon">
          <MessageCircleQuestion size={18} aria-hidden="true" />
        </span>
        <div className="decision-heading">
          <strong>{question.nodeName}</strong>
          <span>{question.workflowName}</span>
        </div>
        <span className="decision-status" role="status">
          {confirm
            ? translate("等待确认", "Waiting for confirmation")
            : translate("等待回答", "Waiting for an answer.")}
        </span>
      </header>
      <div className="decision-body">
        <p className="decision-question">{question.prompt}</p>
        {question.choices ? (
          <fieldset className="workflow-answer-options">
            <legend>
              {multiple
                ? translate("选择一项或多项", "Select one or more")
                : translate("选择一项", "Select One")}
            </legend>
            {question.choices.map((option) => (
              <label key={option.id}>
                <input
                  type={multiple ? "checkbox" : "radio"}
                  name={field}
                  value={option.id}
                  checked={choiceIds.includes(option.id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setChoiceIds((ids) =>
                      multiple
                        ? checked
                          ? [...ids, option.id]
                          : ids.filter((id) => id !== option.id)
                        : [option.id],
                    );
                  }}
                />
                {option.label}
              </label>
            ))}
          </fieldset>
        ) : (
          <label className="decision-note" htmlFor={field}>
            {confirm
              ? translate("补充说明（可选）", "Additional notes (optional)")
              : translate("你的回答", "Your answer.")}
            <Textarea
              id={field}
              value={text}
              rows={3}
              maxLength={12000}
              required={!confirm}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
      <footer className="decision-footer">
        <Button
          type="button"
          className="secondary"
          onClick={() => void useHub.getState().stop(sessionId)}
        >
          {translate("停止流程", "Stop Process")}
        </Button>
        {confirm && (
          <Button type="button" className="secondary" onClick={() => respond(false)}>
            {translate("拒绝执行", "Denied execution")}
          </Button>
        )}
        <Button type="submit" className="primary" disabled={!ready}>
          {confirm
            ? translate("确认执行", "Confirmation of implementation")
            : translate("提交回答", "Submission of responses")}
        </Button>
      </footer>
    </form>
  );
}
