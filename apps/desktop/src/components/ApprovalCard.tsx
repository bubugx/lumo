import { approvalDetails } from "@lumo/protocol/approval-details";
import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useState } from "react";
import { Check, Hand, MessageCircleQuestion, Loader2 } from "lucide-react";
import type { Message } from "../lib/types";
import { useHub } from "../lib/store";
import { errorText } from "../lib/bridge";
import {
  QuestionAnswerFields,
  composeQuestionAnswer,
} from "./QuestionAnswerFields";
type Question = {
  id: string;
  title: string;
  options: { label: string; description?: string }[];
};
export function ApprovalCard({ message }: { message: Message }) {
  const approval = message.approval!;
  const approve = useHub(s => s.approve);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const input = (approval.input || {}) as Record<string, unknown>;
  const raw = Array.isArray(input.questions)
    ? (input.questions as Record<string, unknown>[])
    : [];
  const questions: Question[] = raw.length
    ? raw.map((q, i) => ({
        id: String(q.id || q.question || q.header || i),
        title: String(q.question || q.header || "你的选择"),
        options: (Array.isArray(q.options) ? q.options : []).map((o) =>
          typeof o === "string" ? { label: o } : (o as Question["options"][0]),
        ),
      }))
    : [{ id: "answer", title: approval.title, options: [] }];
  const respond = async (allow: boolean, allowScreenCaptureForRun = false) => {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      await approve(
        message,
        allow,
        approval.question
          ? JSON.stringify(
              Object.fromEntries(
                questions.map((q) => [
                  q.id,
                  composeQuestionAnswer(
                    choices[q.id] || "",
                    answers[q.id] || "",
                  ),
                ]),
              ),
            )
          : undefined,
        allowScreenCaptureForRun,
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSending(false);
    }
  };
  const details = approvalDetails(approval.title, input);
  return (
    <section
      className={`approval-card ${approval.question ? "question-card" : ""}`}
      aria-label={approval.question ? "Agent 需要你的回答" : "操作审批"}
    >
      <header>
        {approval.question ? (
          <MessageCircleQuestion size={19} />
        ) : (
          <Hand size={19} />
        )}
        <strong>
          {approval.question ? "需要你补充信息" : "允许此操作吗？"}
        </strong>
        <span>等待你</span>
      </header>
      {!approval.question && (
        <>
          <p><strong>{details.title}</strong></p>
          {details.description && <pre className="approval-command">{details.description}</pre>}
          {details.command && <pre className="approval-command">{details.command}</pre>}
          <details>
            <summary>操作详情</summary>
            <pre>{JSON.stringify(approval.input, null, 2)}</pre>
          </details>
        </>
      )}
      {approval.question && (
        <div className="decision-body">
          {questions.map((q, index) => (
            <section className="agent-question" key={q.id} aria-label={q.title}>
              {questions.length > 1 && (
                <span className="answer-input-hint">
                  问题 {index + 1} / {questions.length}
                </span>
              )}
              <p className="decision-question">{q.title}</p>
              <QuestionAnswerFields
                options={q.options}
                choice={choices[q.id] || ""}
                details={answers[q.id] || ""}
                onChoice={(value) =>
                  setChoices((v) => ({ ...v, [q.id]: value }))
                }
                onDetails={(value) =>
                  setAnswers((v) => ({ ...v, [q.id]: value }))
                }
                disabled={sending}
              />
            </section>
          ))}
        </div>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <footer
        className={approval.question ? "decision-footer" : "approval-actions"}
      >
        {approval.question && (
          <span className="decision-footer-hint">提交后 Agent 将继续执行</span>
        )}
        <UiButton
          className="secondary"
          disabled={sending}
          onClick={() => void respond(false)}
        >
          {approval.question ? "取消" : "拒绝"}
        </UiButton>
        {!approval.question && input.tool === "computer_screenshot" && (
          <UiButton className="secondary" disabled={sending} onClick={() => void respond(true, true)}>
            本次任务允许截图
          </UiButton>
        )}
        <UiButton
          className="primary"
          disabled={
            sending ||
            (approval.question &&
              questions.some(
                (q) =>
                  !composeQuestionAnswer(
                    choices[q.id] || "",
                    answers[q.id] || "",
                  ),
              ))
          }
          onClick={() => void respond(true)}
        >
          {sending ? (
            <Loader2 size={14} className="spin" />
          ) : (
            <Check size={14} />
          )}
          {sending
            ? "正在提交…"
            : approval.question
              ? "提交回答"
              : "允许此次操作"}
        </UiButton>
      </footer>
    </section>
  );
}
