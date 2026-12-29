import { useState, type FormEvent } from "react";
import { Button, Checkbox, MessageFeedback, Textarea } from "@lumo/ui";
import { ChevronRight, ListChecks, ShieldAlert } from "lucide-react";
import {
  type CollaborationStage,
  type CollaborationState,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { t } from "../lib/i18n";
import {
  collaborationStageName,
  teamTaskGroup,
  teamTaskGroupFields,
  teamTaskGroups,
  teamsWithAccess,
  type TeamCommand,
} from "../lib/team-collaboration";
import { taskAssignmentRunning } from "../lib/team-task-inbox";
import { Field, Options, read, useTeamAction } from "./TeamCollaborationForm";
import { Modal } from "./Modal";
import { Menu } from "./Select";
import { TeamTaskContext } from "./TeamTaskContext";
import { TeamTaskFlow, TeamTaskStatus } from "./TeamTaskFlow";
import "./TeamCollaboration.less";

type OnTask = (id: string) => void;
const groupOptions = (values: string[]) => [
  { value: "", label: t("未分组", "Ungrouped") },
  ...values.map((value) => ({ value, label: value })),
];
const named = (team: CollaborationTeam, id: string) =>
  team.members.find((member) => member.id === id)?.name || t("原团队成员", "Former member");

export function TeamTaskForm({
  snapshot,
  parent,
  local,
  fixedTeamId,
  inCreateDialog,
  onClose,
  onTask,
}: {
  snapshot: CollaborationState;
  parent?: CollaborationTask;
  local?: TaskInboxItem;
  fixedTeamId?: string;
  inCreateDialog?: {
    title: string;
    instruction: string;
    onChange: (field: "title" | "instruction", value: string) => void;
    onBusyChange: (busy: boolean) => void;
  };
  onClose: () => void;
  onTask: OnTask;
}) {
  const availableTeams = teamsWithAccess(snapshot);
  const [teamId, setTeamId] = useState(
    parent?.teamId || fixedTeamId || availableTeams[0]?.id || "",
  );
  const team = availableTeams.find((team) => team.id === teamId);
  const [assignee, setAssignee] = useState(snapshot.memberId);
  const running = !!local && taskAssignmentRunning(local);
  const { error, busy, submit } = useTeamAction();
  const label = parent
    ? t("拆分子任务", "Split into subtask")
    : local
      ? t("分派任务", "Assign task")
      : t("新建团队任务", "New team task");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!team || busy) return;
    const value = read(event.currentTarget);
    inCreateDialog?.onBusyChange(true);
    try {
      await submit(
        {
          action: "create-task",
          teamId,
          parentId: parent?.id,
          title: value("title"),
          instruction: value("instruction"),
          assignee: value("assignee"),
          ...teamTaskGroupFields(team, value("group")),
        },
        ({ result }) => {
          onClose();
          if (result.taskId) onTask(result.taskId);
        },
        local?.id,
      );
    } finally {
      inCreateDialog?.onBusyChange(false);
    }
  }
  const objective = (
    <>
      <Field
        name="title"
        label={t("任务名称", "Task name")}
        initial={inCreateDialog?.title ?? local?.title}
        onChange={inCreateDialog && ((value) => inCreateDialog.onChange("title", value))}
        placeholder={t("需要完成什么？", "What needs to be done?")}
      />
      <Field
        name="instruction"
        label={t("任务说明", "Task instructions")}
        initial={inCreateDialog?.instruction ?? local?.instruction}
        onChange={inCreateDialog && ((value) => inCreateDialog.onChange("instruction", value))}
        placeholder={t(
          "描述目标、范围和验收要求…",
          "Describe the goal, scope and acceptance criteria…",
        )}
        multiline
        max={16000}
      />
    </>
  );
  const form = (
    <form onSubmit={save}>
      {local ? (
        <>
          <h3 className="team-assignment-title">{local.title}</h3>
          <details
            className="team-assignment-content"
            open={!local.title.trim() || !local.instruction.trim()}
            onInvalidCapture={(event) => {
              event.currentTarget.open = true;
            }}
          >
            <summary>{t("共享内容", "Shared content")}</summary>
            <small className="team-collaboration-muted">
              {t(
                "团队可见任务名称和阶段，任务说明仅对参与人可见。",
                "The team sees the title and stage. Only participants see the instructions.",
              )}
            </small>
            {objective}
          </details>
        </>
      ) : (
        objective
      )}
      {!parent && !fixedTeamId && availableTeams.length > 1 && (
        <Options
          name="team"
          label={t("团队", "Team")}
          options={availableTeams.map((team) => ({ value: team.id, label: team.name }))}
          initial={teamId}
          onChange={(id) => {
            setTeamId(id);
            setAssignee(snapshot.memberId);
          }}
        />
      )}
      {running && (
        <p className="team-collaboration-muted">
          {t(
            "当前执行结束后，即可分派给其他成员。",
            "Assign to another member once the current run ends.",
          )}
        </p>
      )}
      {team && (
        <div className="team-collaboration-fields" key={team.id}>
          <Options
            name="assignee"
            label={t("执行人", "Assignee")}
            options={team.members
              .filter(
                (member) => !member.accessDisabled && (!running || member.id === snapshot.memberId),
              )
              .map((member) => ({ value: member.id, label: member.name }))}
            initial={snapshot.memberId}
            onChange={setAssignee}
          />
          <Options
            name="group"
            label={t("分组", "Group")}
            options={groupOptions(teamTaskGroups(team, snapshot.tasks))}
          />
        </div>
      )}
      <MessageFeedback>{error}</MessageFeedback>
      <div className="modal-actions">
        <Button type="button" disabled={busy} onClick={onClose}>
          {t("取消", "Cancel")}
        </Button>
        <Button type="submit" className="primary" loading={busy} disabled={!team}>
          {local
            ? t("确认分派", "Confirm assignment")
            : parent
              ? t("创建子任务", "Create subtask")
              : assignee === snapshot.memberId
                ? t("创建任务", "Create task")
                : t("创建并分派", "Create and assign")}
        </Button>
      </div>
    </form>
  );
  return inCreateDialog ? (
    form
  ) : (
    <Modal title={label} className="team-collaboration-modal" onClose={busy ? () => {} : onClose}>
      {form}
    </Modal>
  );
}

const stages: CollaborationStage[] = ["offered", "clarify", "ready", "running", "review", "done"];

type DetailsAction =
  "decline" | "deliver" | "review" | "discuss" | "assign" | "progress" | "classify-task";

export function TeamTaskDetail({
  task,
  snapshot,
  onTask,
  local,
  focusFlow,
  execution,
}: {
  task: CollaborationTask;
  snapshot: CollaborationState;
  onTask: (id: string, focusFlow?: boolean) => void;
  local?: TaskInboxItem;
  focusFlow?: boolean;
  execution?: { open: () => void; ready: boolean };
}) {
  const [form, setForm] = useState<DetailsAction>();
  const [reviewVersion, setReviewVersion] = useState<number>();
  const [missingReviewFeedback, setMissingReviewFeedback] = useState(false);
  const [split, setSplit] = useState(false);
  const { busy, error, submit } = useTeamAction();
  const team = snapshot.teams.find((team) => team.id === task.teamId);
  if (!team) return null;
  const currentTeam = team;
  const assignee = task.assignee === snapshot.memberId;
  const assigner = task.assigner === snapshot.memberId;
  const reviewer = task.reviewer === snapshot.memberId;
  const participants = assignee || assigner || reviewer;
  const working = ["clarify", "ready", "running"].includes(task.stage);
  const delivery = task.deliveries.at(-1);
  const rev = { taskId: task.id, revision: task.revision };
  const history = [...task.events].reverse();
  const localStage = local && taskInboxStage(local);
  const blockingDiscussion = task.threads.some((thread) => thread.blocking && !thread.resolved);
  const pendingChildren = snapshot.tasks.some(
    (child) => child.parentId === task.id && child.stage !== "done",
  );
  const blocks = blockingDiscussion || pendingChildren;
  const staleReview =
    form === "review" && (task.stage !== "review" || delivery?.version !== reviewVersion);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = read(event.currentTarget);
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    let input: TeamCommand;
    switch (form) {
      case "decline":
        input = { action: "decline", ...rev, note: value("note") };
        break;
      case "deliver":
        input = {
          action: "deliver",
          ...rev,
          summary: value("summary"),
          artifacts: value("artifacts")
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        };
        break;
      case "review": {
        if (!reviewVersion || staleReview) return;
        const verdict = button?.value === "rework" ? "rework" : "accept";
        const feedback = value("feedback");
        if (verdict === "rework" && !feedback) {
          setMissingReviewFeedback(true);
          (
            event.currentTarget.elements.namedItem("feedback") as HTMLTextAreaElement | null
          )?.focus();
          return;
        }
        setMissingReviewFeedback(false);
        input = {
          action: "review",
          ...rev,
          verdict,
          version: reviewVersion,
          feedback,
        };
        break;
      }
      case "discuss":
        input = {
          action: "discuss",
          ...rev,
          title: value("title"),
          anchor: value("anchor"),
          text: value("text"),
          blocking: value("blocking") === "on",
        };
        break;
      case "assign":
        input = { action: "assign", ...rev, assignee: value("assignee") };
        break;
      case "progress": {
        const phase = value("stage");
        input = {
          action: "progress",
          ...rev,
          stage: phase === "running" || phase === "clarify" ? phase : "ready",
          summary: value("summary"),
        };
        break;
      }
      case "classify-task":
        input = {
          action: "classify-task",
          ...rev,
          ...teamTaskGroupFields(currentTeam, value("group"), task.type),
        };
        break;
      default:
        return;
    }
    void submit(input, () => setForm(undefined));
  }

  const actionLabel = {
    decline: t("退回任务", "Return task"),
    deliver: t("提交交付", "Submit delivery"),
    review: t("验收交付", "Review delivery"),
    discuss: t("发起讨论", "Start discussion"),
    assign: t("重新分派", "Reassign"),
    progress: t("更新进展", "Update progress"),
    "classify-task": t("调整分组", "Change group"),
  };
  const configureExecution = working && assignee && execution?.ready;
  const showExecution = working && assignee && localStage === "running" && execution;
  const canDeliver = assignee && working;
  const deliveryDisabled = busy || blocks || localStage === "running";
  const menuItems: Parameters<typeof Menu>[0]["items"] = [];
  if (canDeliver && (configureExecution || showExecution))
    menuItems.push({
      label: actionLabel.deliver,
      onSelect: () => setForm("deliver"),
      disabled: deliveryDisabled,
    });
  if (canDeliver)
    menuItems.push({ label: actionLabel.progress, onSelect: () => setForm("progress") });
  if ((assignee || assigner) && working)
    menuItems.push({
      label: t("拆分子任务", "Split subtask"),
      onSelect: () => setSplit(true),
    });
  if (task.stage !== "done")
    menuItems.push({ label: actionLabel.discuss, onSelect: () => setForm("discuss") });
  if ((assignee || assigner) && task.stage !== "done")
    menuItems.push({
      label: actionLabel["classify-task"],
      onSelect: () => setForm("classify-task"),
    });
  const flow = (
    <TeamTaskFlow
      task={task}
      tasks={snapshot.tasks}
      memberName={(id) => named(team, id)}
      onSelect={(id) => onTask(id, true)}
      focusSelected={focusFlow}
    />
  );
  return (
    <div className="team-task-detail">
      <div className="team-task-heading">
        <div>
          <small>{[team.name, teamTaskGroup(task)].filter(Boolean).join(" · ")}</small>
          <h2>{task.title}</h2>
        </div>
        <TeamTaskStatus stage={task.stage} className="team-task-stage" />
      </div>
      <dl className="team-task-people">
        <div>
          <dt>{t("分派人", "Assigned by")}</dt>
          <dd>{named(team, task.assigner)}</dd>
        </div>
        <div>
          <dt>{t("执行人", "Assignee")}</dt>
          <dd>{named(team, task.assignee)}</dd>
        </div>
        <div>
          <dt>{t("验收人", "Reviewer")}</dt>
          <dd>{named(team, task.reviewer)}</dd>
        </div>
      </dl>
      {task.summaryOnly ? (
        <>
          <p className="team-collaboration-muted">
            {t(
              "当前仅可查看任务摘要。任务详情仅向指定参与人开放。",
              "This task’s details are available to its named participants.",
            )}
          </p>
          {flow}
        </>
      ) : (
        <>
          <section className="team-task-section team-task-requirements">
            <h3>
              <ListChecks size={15} aria-hidden="true" /> {t("任务要求", "Requirements")}
            </h3>
            <p>{task.instruction}</p>
          </section>
          {task.progress && (
            <section className="team-task-section">
              <h3>{t("最新进展", "Latest progress")}</h3>
              <p>{task.progress}</p>
            </section>
          )}
          <MessageFeedback>{error}</MessageFeedback>
          {task.stage !== "done" && (
            <div className="team-collaboration-toolbar">
              {assignee && task.stage === "offered" && (
                <Button
                  className="primary"
                  loading={busy}
                  onClick={() => void submit({ action: "accept", ...rev }, () => onTask(task.id))}
                >
                  {t("接收任务", "Accept assignment")}
                </Button>
              )}
              {assignee && !assigner && task.stage === "offered" && (
                <Button className="secondary" disabled={busy} onClick={() => setForm("decline")}>
                  {actionLabel.decline}
                </Button>
              )}
              {assigner && task.stage === "offered" && (
                <Button
                  className={assignee ? "secondary" : "primary"}
                  disabled={busy}
                  onClick={() => setForm("assign")}
                >
                  {actionLabel.assign}
                </Button>
              )}
              {(configureExecution || showExecution) && execution && (
                <Button className="primary" disabled={busy} onClick={execution.open}>
                  {configureExecution
                    ? t("前往执行", "Go to execution")
                    : t("查看执行会话", "View execution session")}
                </Button>
              )}
              {canDeliver && !configureExecution && !showExecution && (
                <Button
                  className="primary"
                  disabled={deliveryDisabled}
                  onClick={() => setForm("deliver")}
                >
                  {actionLabel.deliver}
                </Button>
              )}
              {reviewer && task.stage === "review" && (
                <Button
                  className="primary"
                  disabled={busy || !delivery}
                  onClick={() => {
                    setReviewVersion(delivery?.version);
                    setMissingReviewFeedback(false);
                    setForm("review");
                  }}
                >
                  {actionLabel.review}
                </Button>
              )}
              {!!menuItems.length && (
                <Menu
                  label={t("更多协作操作", "More collaboration actions")}
                  trigger={
                    <Button className="secondary" disabled={busy}>
                      {t("更多协作操作", "More collaboration actions")}
                    </Button>
                  }
                  items={menuItems}
                />
              )}
            </div>
          )}
          {blocks && working && (
            <p className="team-task-blocked">
              <ShieldAlert size={15} aria-hidden="true" />
              {blockingDiscussion && pendingChildren
                ? t(
                    "交付前需解决阻塞讨论，并完成子任务验收。",
                    "Resolve blocking discussions and complete subtask reviews before delivery.",
                  )
                : blockingDiscussion
                  ? t("解决阻塞讨论后可提交交付。", "Resolve blocking discussions before delivery.")
                  : t("子任务全部验收后可提交交付。", "Complete subtask reviews before delivery.")}
            </p>
          )}
          {flow}
          {!!task.threads.length && (
            <section className="team-task-section">
              <h3>{t("讨论", "Discussions")}</h3>
              {task.threads.map((thread) => (
                <details
                  className="team-task-thread"
                  key={thread.id}
                  open={(thread.blocking && !thread.resolved) || undefined}
                >
                  <summary>
                    <ChevronRight className="team-task-disclosure" size={14} aria-hidden="true" />
                    <span className="team-task-record-title">
                      <strong>{thread.title}</strong>
                      <small>{thread.anchor}</small>
                    </span>
                    <TeamTaskStatus
                      stage={thread.resolved ? "done" : thread.blocking ? "clarify" : "ready"}
                      label={
                        thread.resolved
                          ? t("已解决", "Resolved")
                          : thread.blocking
                            ? t("阻塞交付", "Blocking delivery")
                            : t("讨论中", "Open")
                      }
                    />
                  </summary>
                  {thread.messages.map((entry) => (
                    <div key={entry.id}>
                      <small>
                        {named(currentTeam, entry.author)} · {new Date(entry.at).toLocaleString()}
                      </small>
                      <p>{entry.text}</p>
                    </div>
                  ))}
                  {thread.conclusion && (
                    <p>
                      <strong>{t("结论", "Resolution")} </strong>
                      {thread.conclusion}
                    </p>
                  )}
                  {!thread.resolved && task.stage !== "done" && (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        const current = event.currentTarget;
                        const button = (event.nativeEvent as SubmitEvent)
                          .submitter as HTMLButtonElement | null;
                        const action = button?.value === "resolve" ? "resolve" : "reply";
                        void submit(
                          { action, ...rev, threadId: thread.id, text: read(current)("text") },
                          () => current.reset(),
                        );
                      }}
                    >
                      <Field
                        name="text"
                        label={t("回复或记录结论", "Reply or record resolution")}
                        multiline
                        max={8000}
                      />
                      <Button type="submit" className="secondary" value="reply" disabled={busy}>
                        {t("回复", "Reply")}
                      </Button>
                      {(participants || thread.messages[0]?.author === snapshot.memberId) && (
                        <Button type="submit" className="plain" value="resolve" disabled={busy}>
                          {t("确认结论", "Resolve")}
                        </Button>
                      )}
                    </form>
                  )}
                </details>
              ))}
            </section>
          )}
          {!!task.deliveries.length && (
            <section className="team-task-section">
              <h3>{t("交付与验收", "Deliveries and reviews")}</h3>
              {[...task.deliveries].reverse().map((item) => (
                <details
                  className="team-task-thread"
                  key={item.version}
                  open={item.version === delivery?.version || undefined}
                >
                  <summary>
                    <ChevronRight className="team-task-disclosure" size={14} aria-hidden="true" />
                    <span className="team-task-record-title">
                      <strong>v{item.version}</strong>
                      <small>{named(team, item.author)}</small>
                    </span>
                    <TeamTaskStatus
                      stage={
                        item.verdict === "accept"
                          ? "done"
                          : item.verdict === "rework"
                            ? "clarify"
                            : "review"
                      }
                      label={
                        item.verdict === "accept"
                          ? t("已通过", "Accepted")
                          : item.verdict === "rework"
                            ? t("待调整", "Changes requested")
                            : t("待验收", "In review")
                      }
                    />
                  </summary>
                  <p>{item.summary}</p>
                  {!!item.artifacts.length && (
                    <ul>
                      {item.artifacts.map((artifact, index) => (
                        <li key={index}>
                          {/^https?:\/\//i.test(artifact) ? (
                            <a href={artifact} target="_blank" rel="noreferrer">
                              {artifact}
                            </a>
                          ) : (
                            artifact
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {item.feedback && <p>{item.feedback}</p>}
                </details>
              ))}
            </section>
          )}
          <TeamTaskContext
            task={task}
            team={team}
            memberId={snapshot.memberId}
            canShare={!!local && assignee}
          />
          <section className="team-task-section">
            <h3>{t("任务动态", "Task activity")}</h3>
            <ol className="team-task-history">
              {history.map((item) => (
                <li key={item.id}>
                  <span>{item.text}</span>
                  <small>
                    {named(team, item.author)} · {new Date(item.at).toLocaleString()}
                  </small>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      {split && (
        <TeamTaskForm
          snapshot={snapshot}
          parent={task}
          onClose={() => setSplit(false)}
          onTask={onTask}
        />
      )}
      {form && (
        <Modal
          title={actionLabel[form]}
          className="team-collaboration-modal"
          onClose={() => {
            if (!busy) setForm(undefined);
          }}
        >
          <form onSubmit={save}>
            {form === "decline" && (
              <Field name="note" label={t("退回原因", "Reason for return")} multiline max={2000} />
            )}
            {form === "deliver" && (
              <>
                <Field
                  name="summary"
                  label={t("交付说明", "Delivery summary")}
                  initial={local?.recordedEvidence}
                  multiline
                  max={16000}
                />
                <Field
                  name="artifacts"
                  label={t(
                    "成果链接或引用，每行一项",
                    "Artifact links or references, one per line",
                  )}
                  multiline
                  max={30000}
                  required={false}
                />
              </>
            )}
            {form === "review" && (
              <>
                {staleReview ? (
                  <MessageFeedback>
                    {t(
                      "交付已更新，请重新打开验收。",
                      "Delivery changed. Reopen it to review the current version.",
                    )}
                  </MessageFeedback>
                ) : (
                  <p className="team-review-summary">
                    <span
                      className="team-review-version"
                      title={t("交付版本 {0}", "Delivery version {0}", reviewVersion ?? "")}
                    >
                      v{reviewVersion}
                    </span>{" "}
                    <span>{delivery?.summary}</span>
                  </p>
                )}
                <Textarea
                  name="feedback"
                  aria-label={t("验收意见", "Review feedback")}
                  aria-invalid={missingReviewFeedback || undefined}
                  aria-describedby={missingReviewFeedback ? "team-review-feedback-hint" : undefined}
                  placeholder={t("填写验收意见（可选）", "Review feedback (optional)")}
                  className="team-review-feedback"
                  rows={3}
                  maxLength={4000}
                  onChange={(event) => {
                    if (event.target.value.trim()) setMissingReviewFeedback(false);
                  }}
                />
                {missingReviewFeedback && (
                  <p id="team-review-feedback-hint" className="team-review-hint" role="status">
                    {t("请说明希望调整的内容。", "Describe what should be adjusted.")}
                  </p>
                )}
              </>
            )}
            {form === "discuss" && (
              <>
                <Field name="title" label={t("讨论主题", "Subject")} max={200} />
                <Field
                  name="anchor"
                  label={t("讨论位置", "Location")}
                  initial={task.title}
                  max={200}
                />
                <Field name="text" label={t("讨论内容", "Message")} multiline max={8000} />
                <label>
                  <Checkbox name="blocking" />
                  {t("阻塞交付", "Blocks delivery")}
                </label>
              </>
            )}
            {form === "assign" && (
              <Options
                name="assignee"
                label={t("执行人", "Assignee")}
                initial={task.assignee}
                options={team.members
                  .filter((member) => !member.accessDisabled)
                  .map((member) => ({ value: member.id, label: member.name }))}
              />
            )}
            {form === "progress" && (
              <>
                <Options
                  name="stage"
                  label={t("阶段", "Stage")}
                  initial={task.stage}
                  options={stages
                    .filter((stage) => ["clarify", "ready", "running"].includes(stage))
                    .map((stage) => ({ value: stage, label: collaborationStageName(stage) }))}
                />
                <Field
                  name="summary"
                  label={t("最新进展", "Latest progress")}
                  initial={task.progress}
                  multiline
                  max={4000}
                  required={false}
                />
              </>
            )}
            {form === "classify-task" && (
              <Options
                name="group"
                label={t("分组", "Group")}
                initial={teamTaskGroup(task)}
                options={groupOptions(teamTaskGroups(team, snapshot.tasks))}
              />
            )}
            <MessageFeedback>{error}</MessageFeedback>
            <div className="modal-actions">
              <Button type="button" disabled={busy} onClick={() => setForm(undefined)}>
                {t("取消", "Cancel")}
              </Button>
              {form === "review" ? (
                <>
                  <Button
                    type="submit"
                    className="secondary"
                    value="rework"
                    disabled={busy || staleReview}
                  >
                    {t("请调整", "Request changes")}
                  </Button>
                  <Button
                    type="submit"
                    className="primary"
                    value="accept"
                    loading={busy}
                    disabled={blocks || staleReview}
                  >
                    {t("通过验收", "Accept delivery")}
                  </Button>
                </>
              ) : (
                <Button type="submit" className="primary" loading={busy}>
                  {actionLabel[form]}
                </Button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
