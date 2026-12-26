import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useState } from "react";
import { MessageCircleQuestion, UserPlus } from "lucide-react";
import { useHub } from "../lib/store";
import { uid, errorText } from "../lib/bridge";
import type { Role, Session, TeamInteraction as Request } from "../lib/types";
import { Select } from "./Select";
import { QuestionAnswerFields, composeQuestionAnswer } from "./QuestionAnswerFields";
import { conversationTeamRun } from "../lib/team-governance";

export function TeamInteraction({ session }: { session?: Session }) {
  const run = conversationTeamRun(session);
  const request = run?.status === "waiting" ? run.governance?.interaction : undefined;
  return session && request ? (
    <Decision key={request.id} session={session} request={request} />
  ) : null;
}
function Decision({ session, request }: { session: Session; request: Request }) {
  const roles = useHub((s) => s.roles),
    agents = useHub((s) => s.agents),
    detections = useHub((s) => s.detections);
  const installed = agents.filter((a) => detections.some((d) => d.id === a.id && d.installed));
  const [choice, setChoice] = useState("");
  const [answer, setAnswer] = useState(""),
    [selected, setSelected] = useState(request.roleIds[0] || "");
  const [draftId] = useState(uid),
    [name, setName] = useState(request.draft?.name || ""),
    [identity, setIdentity] = useState(request.draft?.identity || "");
  const [agentId, setAgentId] = useState(installed[0]?.id || ""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const question = request.kind === "question",
    creating = request.kind === "create_role";
  const submit = async (approve: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      let role: Role | undefined;
      if (!question && approve) {
        role = creating
          ? {
              id: draftId,
              name: name.trim(),
              identity: identity.trim(),
              agentId,
              profileId: "",
              color: "#6b73a6",
            }
          : roles.find((r) => r.id === selected);
        if (!role || !role.name || !role.identity || !role.agentId)
          throw Error(
            translate(
              "请完善角色身份并选择可用的执行 Agent",
              "Please complete the role identity and select available execution agents.",
            ),
          );
      }
      await useHub
        .getState()
        .respondTeam(
          session.id,
          request.id,
          question ? composeQuestionAnswer(choice, answer) : answer,
          approve,
          role,
        );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="team-decision"
      aria-label={translate("团队需要你的确认", "Team interaction, team needs confirmation.")}
    >
      <header className="decision-header">
        <span className="decision-icon" aria-hidden="true">
          {question ? <MessageCircleQuestion size={18} /> : <UserPlus size={18} />}
        </span>
        <div className="decision-heading">
          <strong>
            {question
              ? translate("需要你确认", "I need your confirmation.")
              : translate("补充团队角色", "Team interaction, supplement team roles.")}
          </strong>
          <span>
            {roles.find((r) => r.id === request.requestedBy)?.name ||
              translate("团队管理者", "Team Manager")}
          </span>
        </div>
        <span className="decision-status">
          {question
            ? translate("等待回答", "Waiting for answer")
            : translate("等待确认", "Waiting for confirmation")}
        </span>
      </header>
      <div className="decision-body">
        <p className="decision-question">{request.question}</p>
        {question && (
          <QuestionAnswerFields
            options={request.options.map((label) => ({ label }))}
            choice={choice}
            details={answer}
            onChoice={setChoice}
            onDetails={setAnswer}
            disabled={busy}
          />
        )}
        {!question && !creating && (
          <Select
            label={translate("选择加入的角色", "Team interaction, choose role to join.")}
            value={selected}
            onValueChange={setSelected}
            options={request.roleIds.map((id) => ({
              value: id,
              label:
                roles.find((r) => r.id === id)?.name || translate("角色已移除", "Role Removed"),
            }))}
          />
        )}
        {creating && (
          <div className="team-decision-fields">
            <label>
              {translate("角色名称", "Role name")}
              <UiInput
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              {translate("身份与能力", "Identity and competence")}
              <UiTextarea
                value={identity}
                maxLength={4000}
                onChange={(e) => setIdentity(e.target.value)}
                disabled={busy}
              />
            </label>
            <Select
              label={translate("新角色的执行 Agent", "Implementation of a new role")}
              value={agentId}
              onValueChange={setAgentId}
              options={installed.map((a) => ({ value: a.id, label: a.name }))}
            />
          </div>
        )}
        {!question && (
          <label className="decision-note">
            {translate("补充说明（可选）", "Optional explanation")}
            <UiTextarea
              aria-label={translate("团队确认回答", "Team interaction, team confirms answer.")}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              maxLength={12000}
              rows={3}
              placeholder={translate(
                "可以说明角色边界或调整要求",
                "Could indicate the boundaries of the role or adjust the requirements",
              )}
              disabled={busy}
            />
          </label>
        )}
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <footer className="decision-footer">
        <span className="decision-footer-hint">
          {question
            ? translate("提交后团队将继续执行", "Team interaction, submit after team continues.")
            : translate("确认后更新团队分工", "Team interaction, confirm after team continues.")}
        </span>
        {!question && (
          <UiButton className="secondary" disabled={busy} onClick={() => void submit(false)}>
            {translate("暂不加入，调整方案", "Team interaction, not join for now, adjust plan.")}
          </UiButton>
        )}
        <UiButton
          loading={busy}
          className="primary"
          disabled={
            busy ||
            (question && !composeQuestionAnswer(choice, answer)) ||
            (creating && (!name.trim() || !identity.trim() || !agentId))
          }
          onClick={() => void submit(true)}
        >
          {busy
            ? translate("正在提交…", "Approval Card")
            : question
              ? translate("提交并继续", "ConversationTaskReview submit and continue")
              : creating
                ? translate("创建并启用角色", "Team interaction, create and enable role.")
                : translate("确认加入群聊", "Team interaction, confirm joining group chat.")}
        </UiButton>
      </footer>
    </section>
  );
}
