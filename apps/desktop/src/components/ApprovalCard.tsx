import { t as translate } from "../lib/i18n";
import { approvalDetails, lumoApproval } from "@lumo/protocol/approval-details";
import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useState } from "react";
import { Check, FolderPlus, Hand, MessageCircleQuestion, Users } from "lucide-react";
import type { Message } from "../lib/types";
import { useHub } from "../lib/store";
import { errorText } from "../lib/bridge";
import { openProjectEditor } from "../lib/project-editor";
import { QuestionAnswerFields, composeQuestionAnswer } from "./QuestionAnswerFields";
import "./ConciergeApproval.less";
type Question = {
  id: string;
  title: string;
  options: { label: string; description?: string }[];
};
export function ApprovalCard({
  message,
  onRespond,
  disabled = false,
}: {
  message: Message;
  onRespond?: (
    message: Message,
    allow: boolean,
    answer?: string,
    allowScreenCaptureForRun?: boolean,
  ) => Promise<void>;
  disabled?: boolean;
}) {
  const approval = message.approval!;
  const localApprove = useHub((s) => s.approve);
  const approve = onRespond || localApprove;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const input = (approval.input || {}) as Record<string, unknown>;
  const lumo = lumoApproval(input);
  const raw = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
  const questions: Question[] = raw.length
    ? raw.map((q, i) => ({
        id: String(q.id || q.question || q.header || i),
        title: String(q.question || q.header || translate("你的选择", "Your choice.")),
        options: (Array.isArray(q.options) ? q.options : []).map((o) =>
          typeof o === "string" ? { label: o } : (o as Question["options"][0]),
        ),
      }))
    : [{ id: "answer", title: approval.title, options: [] }];
  const respond = async (allow: boolean, allowScreenCaptureForRun = false) => {
    if (sending || disabled) return;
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
                  composeQuestionAnswer(choices[q.id] || "", answers[q.id] || ""),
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
  if (lumo) {
    const project = lumo.lumoAction === "projectSetup";
    const heading = project
      ? translate("关联项目工作目录", "Work Directory of Associated Items")
      : translate("确认团队执行方案", "Identification of the team implementation programme");
    const action = project
      ? lumo.workspaceId
        ? translate("关联目录", "Association Directory")
        : translate("创建项目并关联目录", "Create item and associate directory")
      : translate("确认并启动团队", "Confirm and start the team.");
    const roleName = (id: string) =>
      !project && (lumo.roles.find((role) => role.id === id)?.name || id);
    const configure = async () => {
      if (!project || sending || disabled || onRespond) return;
      setSending(true);
      setError("");
      try {
        const saved = await openProjectEditor(lumo.workspaceId, "directory", {
          suggestedName: lumo.name,
          requireDirectory: true,
        });
        if (saved) await approve(message, true, saved.id);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setSending(false);
      }
    };
    return (
      <section
        className="approval-card concierge-approval"
        aria-label={heading}
        data-approval-id={approval.id}
        tabIndex={-1}
      >
        <header>
          {project ? (
            <FolderPlus size={18} aria-hidden="true" />
          ) : (
            <Users size={18} aria-hidden="true" />
          )}
          <strong>{heading}</strong>
          <span>{translate("等待你", "Waiting for you.")}</span>
        </header>
        {project ? (
          <div className="concierge-approval-body">
            <strong>{lumo.name}</strong>
            <p>
              {onRespond
                ? translate(
                    "请在任务所在电脑关联工作目录。保存后，管家会接着处理本次请求。",
                    "Link a working directory on the computer running this task. Lumo Assistant will continue the request after you save.",
                  )
                : translate(
                    "为项目选择工作目录。保存后，管家会接着处理本次请求。",
                    "Choose a working directory for the project. Lumo Assistant will continue after you save.",
                  )}
            </p>
          </div>
        ) : (
          <div className="concierge-approval-body">
            <strong>{lumo.title}</strong>
            <div className="concierge-approval-meta">
              {lumo.projectName} · {roleName(lumo.coordinatorId)}
              {translate("负责协调", " Coordinates")}
            </div>
            <p>{lumo.objective}</p>
            <ol className="concierge-plan-steps">
              {lumo.tasks.map((task) => (
                <li key={task.id}>
                  <strong>{task.title}</strong>
                  <small>
                    {roleName(task.roleId)}
                    {task.dependsOn.length > 0 &&
                      translate(
                        " · 等待 {0}",
                        " • Waiting for {0}",
                        task.dependsOn
                          .map((id) => lumo.tasks.find((step) => step.id === id)?.title || id)
                          .join("、"),
                      )}
                  </small>
                  <p>{task.instruction}</p>
                  <p>
                    <b>{translate("交付", "Delivery")}</b> {task.deliverable}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        )}
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <footer className="approval-actions">
          <UiButton
            className="secondary"
            disabled={sending || disabled}
            onClick={() => void respond(false)}
          >
            {project
              ? translate("取消本次配置", "Cancel this configuration")
              : translate("拒绝方案", "Reject Scheme")}
          </UiButton>
          {(!project || !onRespond) && (
            <UiButton
              className="primary"
              loading={sending}
              disabled={sending || disabled}
              onClick={() => void (project ? configure() : respond(true))}
            >
              <Check size={14} />
              {action}
            </UiButton>
          )}
        </footer>
      </section>
    );
  }
  return (
    <section
      className={`approval-card ${approval.question ? "question-card" : ""}`}
      data-approval-id={approval.id}
      tabIndex={-1}
      aria-label={
        approval.question
          ? translate("Agent 需要你的回答", "Agent, I need your answer.")
          : translate("操作审批", "Operation approval")
      }
    >
      <header>
        {approval.question ? <MessageCircleQuestion size={19} /> : <Hand size={19} />}
        <strong>
          {approval.question
            ? translate("需要你补充信息", "Need to provide additional information")
            : translate("允许此操作吗？", "Allow this operation?")}
        </strong>
        <span>{translate("等待你", "Waiting for you.")}</span>
      </header>
      {!approval.question && (
        <>
          <p>
            <strong>{details.title}</strong>
          </p>
          {details.description && <pre className="approval-command">{details.description}</pre>}
          {details.command && <pre className="approval-command">{details.command}</pre>}
          <details>
            <summary>{translate("操作详情", "Operation details")}</summary>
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
                  {translate("问题 ", "Problem ")}
                  {index + 1} / {questions.length}
                </span>
              )}
              <p className="decision-question">{q.title}</p>
              <QuestionAnswerFields
                options={q.options}
                choice={choices[q.id] || ""}
                details={answers[q.id] || ""}
                onChoice={(value) => setChoices((v) => ({ ...v, [q.id]: value }))}
                onDetails={(value) => setAnswers((v) => ({ ...v, [q.id]: value }))}
                disabled={sending || disabled}
              />
            </section>
          ))}
        </div>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <footer className={approval.question ? "decision-footer" : "approval-actions"}>
        {approval.question && (
          <span className="decision-footer-hint">
            {translate(
              "提交后 Agent 将继续执行",
              "After submission, the agent will continue to run.",
            )}
          </span>
        )}
        <UiButton
          className="secondary"
          disabled={sending || disabled}
          onClick={() => void respond(false)}
        >
          {approval.question ? translate("取消", "Cancel") : translate("拒绝", "Deny")}
        </UiButton>
        {!approval.question && input.tool === "computer_screenshot" && (
          <UiButton
            className="secondary"
            disabled={sending || disabled}
            onClick={() => void respond(true, true)}
          >
            {translate("本次任务允许截图", "The task allows for a screenshot")}
          </UiButton>
        )}
        <UiButton
          loading={sending}
          className="primary"
          disabled={
            sending ||
            disabled ||
            (approval.question &&
              questions.some(
                (q) => !composeQuestionAnswer(choices[q.id] || "", answers[q.id] || ""),
              ))
          }
          onClick={() => void respond(true)}
        >
          <Check size={14} />
          {sending
            ? translate("正在提交…", "Submiting...")
            : approval.question
              ? translate("提交回答", "Submit answer")
              : translate("允许此次操作", "Allow this operation")}
        </UiButton>
      </footer>
    </section>
  );
}
