import { Button, Checkbox, MessageFeedback, Textarea } from "@lumo/ui";
import {
  readTeamDeliveryFile,
  teamDeliveryFileName,
  type CollaborationDelivery,
  type CollaborationDeliveryDraft,
  type CollaborationDeliveryFilePage,
  type CollaborationTask,
} from "@lumo/protocol/team-collaboration";
import { ArrowUpRight, Download, Link2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../lib/bridge";
import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { t } from "../lib/i18n";
import { FileTypeIcon } from "./FileTypeIcon";
import { Modal } from "./Modal";
import { PanelLoading } from "./PanelLoading";
import { Field, read, useTeamAction } from "./TeamCollaborationForm";
import { TeamTaskStatus } from "./TeamTaskFlow";
import "./TeamCollaboration.less";

function useDeliveryDownload(taskId: string) {
  const deviceId = useTeamComputer();
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  async function download(artifact: string, preview = false) {
    if (loading) return;
    setLoading(artifact);
    setError("");
    try {
      const { name, chunks } = await readTeamDeliveryFile((offset) =>
        teamCall<CollaborationDeliveryFilePage>(deviceId, "team_collaboration_delivery_access", {
          request: { action: preview ? "preview" : "read", taskId, artifact, offset },
        }),
      );
      const url = URL.createObjectURL(new Blob(chunks));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading("");
    }
  }
  return { download, loading, error };
}

function TeamDeliveryArtifact({
  name,
  url,
  selection,
  onDownload,
  loading,
  disabled,
}: {
  name: string;
  url?: string | null;
  selection?: { checked: boolean; onChange: (checked: boolean) => void };
  onDownload: () => void;
  loading: boolean;
  disabled: boolean;
}) {
  const details = (
    <>
      <span className="message-artifact-icon">
        {url ? <Link2 size={18} aria-hidden="true" /> : <FileTypeIcon path={name} size={20} />}
      </span>
      <span className="message-artifact-name" title={name}>
        {name}
      </span>
    </>
  );
  const action = url ? t("打开 {0}", "Open {0}", name) : t("下载 {0}", "Download {0}", name);
  const control = {
    className: "team-delivery-artifact-action",
    title: action,
    "aria-label": action,
  };
  return (
    <li className="message-artifact-card team-delivery-artifact">
      {selection && (
        <label className="team-delivery-artifact-choice">
          <Checkbox
            checked={selection.checked}
            onChange={(event) => selection.onChange(event.target.checked)}
          />
          {details}
        </label>
      )}
      {url ? (
        <a {...control} href={url} target="_blank" rel="noreferrer">
          {!selection && details}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      ) : (
        <Button
          {...control}
          type="button"
          loading={loading}
          disabled={disabled}
          onClick={onDownload}
        >
          {!selection && details}
          {!loading && <Download size={16} aria-hidden="true" />}
        </Button>
      )}
    </li>
  );
}

function TeamDeliveryArtifacts({ taskId, artifacts }: { taskId: string; artifacts: string[] }) {
  const download = useDeliveryDownload(taskId);
  if (!artifacts.length) return null;
  return (
    <>
      <ul className="team-delivery-artifacts">
        {artifacts.map((artifact, index) => {
          const name = teamDeliveryFileName(artifact);
          const url = /^https?:\/\//i.test(artifact) ? artifact : undefined;
          return name || url ? (
            <TeamDeliveryArtifact
              key={index}
              name={name || artifact}
              url={url}
              loading={download.loading === artifact}
              disabled={!!download.loading}
              onDownload={() => void download.download(artifact)}
            />
          ) : (
            <li key={index}>{artifact}</li>
          );
        })}
      </ul>
      <MessageFeedback>{download.error}</MessageFeedback>
    </>
  );
}

export function TeamDeliveryCard({
  taskId,
  delivery,
}: {
  taskId: string;
  delivery: CollaborationDelivery;
}) {
  const { version, summary, artifacts, verdict, feedback } = delivery;
  return (
    <article className="team-delivery-card">
      <div className="team-delivery-card-head">
        <p>{summary}</p>
        <div className="team-delivery-card-tags">
          <TeamTaskStatus
            stage={verdict === "accept" ? "done" : verdict === "rework" ? "clarify" : "review"}
            label={
              verdict === "accept"
                ? t("已通过", "Accepted")
                : verdict === "rework"
                  ? t("待调整", "Changes requested")
                  : t("待验收", "In review")
            }
          />
          <span
            className="team-delivery-version"
            title={t("交付版本 {0}", "Delivery version {0}", version)}
          >
            v{version}
          </span>
        </div>
      </div>
      <TeamDeliveryArtifacts taskId={taskId} artifacts={artifacts} />
      {feedback && <p className="team-delivery-feedback">{feedback}</p>}
    </article>
  );
}

export function TeamTaskDeliveryDialog({
  task,
  action,
  blocked,
  onClose,
}: {
  task: CollaborationTask;
  action: "deliver" | "review";
  blocked: boolean;
  onClose: () => void;
}) {
  const { busy, error, submit } = useTeamAction();
  const delivery = task.deliveries.at(-1);
  const [version] = useState(delivery?.version);
  const [missingFeedback, setMissingFeedback] = useState(false);
  const stale = !version || task.stage !== "review" || delivery?.version !== version;
  const close = () => {
    if (!busy) onClose();
  };

  if (action === "deliver")
    return (
      <TeamDeliveryReview
        taskId={task.id}
        revision={task.revision}
        busy={busy}
        error={error}
        onClose={onClose}
        onSubmit={(summary, artifactIds, revision) =>
          void submit(
            { action: "deliver", taskId: task.id, revision, summary, artifactIds },
            onClose,
          )
        }
      />
    );

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || busy || !version) return;
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const verdict = button?.value === "rework" ? "rework" : "accept";
    if (verdict === "accept" && blocked) return;
    const feedback = read(event.currentTarget)("feedback");
    if (verdict === "rework" && !feedback) {
      setMissingFeedback(true);
      (event.currentTarget.elements.namedItem("feedback") as HTMLTextAreaElement | null)?.focus();
      return;
    }
    setMissingFeedback(false);
    void submit(
      { action: "review", taskId: task.id, revision: task.revision, version, verdict, feedback },
      onClose,
    );
  }

  return (
    <Modal
      title={t("验收交付", "Review delivery")}
      className="team-collaboration-modal"
      onClose={close}
    >
      <form onSubmit={review}>
        {stale ? (
          <MessageFeedback>
            {t(
              "交付已更新，请重新打开验收。",
              "Delivery changed. Reopen it to review the current version.",
            )}
          </MessageFeedback>
        ) : (
          delivery && <TeamDeliveryCard taskId={task.id} delivery={delivery} />
        )}
        <Textarea
          name="feedback"
          aria-label={t("验收意见", "Review feedback")}
          aria-invalid={missingFeedback || undefined}
          aria-describedby={missingFeedback ? "team-review-feedback-hint" : undefined}
          placeholder={t("填写验收意见（可选）", "Review feedback (optional)")}
          className="team-review-feedback"
          rows={3}
          maxLength={4000}
          onChange={(event) => {
            if (event.target.value.trim()) setMissingFeedback(false);
          }}
        />
        {missingFeedback && (
          <p id="team-review-feedback-hint" className="team-review-hint" role="status">
            {t("请说明希望调整的内容。", "Describe what should be adjusted.")}
          </p>
        )}
        <MessageFeedback>{error}</MessageFeedback>
        <div className="modal-actions">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button type="submit" className="secondary" value="rework" disabled={busy || stale}>
            {t("请调整", "Request changes")}
          </Button>
          <Button
            type="submit"
            className="primary"
            value="accept"
            loading={busy}
            disabled={blocked || stale}
          >
            {t("通过验收", "Accept delivery")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function TeamDeliveryReview({
  taskId,
  revision,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  taskId: string;
  revision: number;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (summary: string, artifactIds: string[], revision: number) => void;
}) {
  const deviceId = useTeamComputer();
  const [reviewRevision, setReviewRevision] = useState(revision);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<CollaborationDeliveryDraft>();
  const [selected, setSelected] = useState<string[]>([]);
  const [loadError, setLoadError] = useState("");
  const download = useDeliveryDownload(taskId);
  const stale = reviewRevision !== revision;
  useEffect(() => {
    let active = true;
    void teamCall<CollaborationDeliveryDraft>(deviceId, "team_collaboration_delivery_access", {
      request: { action: "draft", taskId },
    }).then(
      (next) => {
        if (!active) return;
        setDraft(next);
        setSelected(next.artifacts.map(({ id }) => id));
      },
      (reason) => {
        if (active) setLoadError(errorText(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, taskId, reload]);

  function refresh() {
    setReviewRevision(revision);
    setDraft(undefined);
    setLoadError("");
    setReload((value) => value + 1);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || !draft) return;
    const summary = read(event.currentTarget)("summary");
    if (summary) onSubmit(summary, selected, reviewRevision);
  }

  return (
    <Modal
      title={t("提交交付", "Submit delivery")}
      className="team-collaboration-modal"
      onClose={busy ? () => {} : onClose}
    >
      <form onSubmit={save}>
        {draft ? (
          <>
            <Field
              name="summary"
              label={t("交付说明", "Delivery summary")}
              initial={draft.summary}
              placeholder={t("说明本次任务的实际结果", "Describe the result of this task")}
              multiline
              max={16000}
            />
            <fieldset className="team-delivery-options" disabled={busy || stale}>
              <legend>{t("成果（可选）", "Deliverables (optional)")}</legend>
              {draft.artifacts.length ? (
                <ul className="team-delivery-artifacts">
                  {draft.artifacts.map((artifact) => (
                    <TeamDeliveryArtifact
                      key={artifact.id}
                      name={artifact.name}
                      url={artifact.url}
                      selection={{
                        checked: selected.includes(artifact.id),
                        onChange: (checked) =>
                          setSelected((current) =>
                            checked
                              ? [...current, artifact.id]
                              : current.filter((id) => id !== artifact.id),
                          ),
                      }}
                      disabled={!!download.loading}
                      loading={download.loading === artifact.id}
                      onDownload={() => void download.download(artifact.id, true)}
                    />
                  ))}
                </ul>
              ) : (
                <p className="team-collaboration-muted">
                  {t(
                    "本次执行没有可附带的产物，可直接提交说明。",
                    "There are no outputs to attach. You can submit the summary.",
                  )}
                </p>
              )}
            </fieldset>
            {!!draft.omitted && (
              <p className="team-collaboration-muted">
                {t(
                  "有 {0} 个文件超过交付的大小或数量上限。",
                  "{0} files exceeded the delivery size or count limit.",
                  draft.omitted,
                )}
              </p>
            )}
            <MessageFeedback>{download.error}</MessageFeedback>
          </>
        ) : (
          !loadError && (
            <PanelLoading label={t("正在整理交付草稿", "Preparing the delivery draft")} />
          )
        )}
        <MessageFeedback>
          {stale
            ? t(
                "任务已更新，请重新核对交付草稿。",
                "The task changed. Reload the draft to review it.",
              )
            : loadError || error}
        </MessageFeedback>
        <div className="modal-actions">
          <Button type="button" disabled={busy} onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          {(stale || loadError) && (
            <Button type="button" disabled={busy} onClick={refresh}>
              {t("重新加载", "Reload")}
            </Button>
          )}
          <Button type="submit" className="primary" disabled={!draft || stale} loading={busy}>
            {t("确认交付", "Confirm delivery")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
