import { getUiLocale, uiText } from "@lumo/ui/locale";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, Loader2 } from "lucide-react";
import { Modal } from "./Modal";
import { Select } from "@lumo/ui/select";
import { errorText, openWorkspaceBrowser } from "./hosting-controls";
import {
  forgeClient,
  forgeWriteLabel,
  forgeWriteStatus,
  type ForgeConnection,
  type ForgeRequest,
  type ForgeWriteAction,
  type ForgeWriteRequest,
  type ForgeWriteReceipt,
} from "./forge";

type Kind = ForgeWriteAction["kind"];
export function ForgeWriteDialog({
  kind,
  repositoryUrl,
  request,
  initialSource,
  connection,
  onClose,
  onWritten,
}: {
  kind: Kind;
  repositoryUrl: string;
  request?: ForgeRequest;
  initialSource?: string;
  connection: ForgeConnection;
  onClose: () => void;
  onWritten: (receipt: ForgeWriteReceipt) => void;
}) {
  const github = connection.provider === "github";
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [source, setSource] = useState(initialSource ?? "");
  const [target, setTarget] = useState("");
  const [draft, setDraft] = useState(connection.provider !== "gitee");
  const [decision, setDecision] = useState<"approve" | "request_changes" | "comment">("approve");
  const [method, setMethod] = useState<"merge" | "squash" | "rebase" | "project">(
    github ? "merge" : "project",
  );
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<ForgeWriteReceipt>();
  const attempt = useRef<ForgeWriteRequest | undefined>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const locked = busy || !!attempt.current;
  const versioned = kind === "merge" || kind === "review";
  const valid =
    !!connection.identity &&
    (!versioned || !!request?.headSha) &&
    (kind !== "create" ||
      !!(title.trim() && source.trim() && target.trim() && source !== target)) &&
    (kind !== "comment" || !!body.trim()) &&
    (kind !== "review" || decision === "approve" || !!body.trim());
  function action(): ForgeWriteAction {
    switch (kind) {
      case "create":
        return { kind, title, body, source, target, draft };
      case "comment":
        return { kind, number: request!.number, body };
      case "review":
        return {
          kind,
          number: request!.number,
          head: request!.headSha!,
          target: request!.targetBranch,
          decision,
          body: github ? body : "",
        };
      case "merge":
        return {
          kind,
          number: request!.number,
          head: request!.headSha!,
          target: request!.targetBranch,
          method,
        };
    }
  }
  function receive(result: ForgeWriteReceipt) {
    if (!alive.current) return;
    setReceipt(result);
    onWritten(result);
  }
  async function submit() {
    if (attempt.current || busy || !valid || !confirmed) return;
    const submitted: ForgeWriteRequest = {
      commandId: crypto.randomUUID(),
      repositoryUrl,
      accountIdentity: connection.identity!,
      action: action(),
    };
    attempt.current = submitted; // synchronous guard, including double-clicks
    setBusy(true);
    setError("");
    try {
      receive(await forgeClient.write(submitted));
    } catch (e) {
      if (alive.current)
        setError(
          uiText(
            "{0}。未获得可靠回执，请核对本次操作记录及平台结果，勿重复提交。",
            "{0}. A reliable receipt is unavailable. Verify the operation record and platform result before submitting again.",
            errorText(e),
          ),
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function checkReceipt() {
    if (!attempt.current || busy) return;
    setBusy(true);
    try {
      const rows = await forgeClient.history(repositoryUrl);
      if (!alive.current) return;
      const result = rows.find((row) => row.commandId === attempt.current!.commandId);
      if (result) {
        setError("");
        receive(result);
      } else
        setError(
          uiText(
            "本机尚无本次操作回执；这不能证明远端未执行。请先检查平台结果，再决定是否新建操作。",
            "This computer has no receipt for the operation. Check the platform before deciding whether to submit a new operation.",
          ),
        );
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <Modal title={forgeWriteLabel(kind)} onClose={onClose}>
      <form
        className="forge-write-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="forge-muted">
          {uiText("以", "Submit as")} {connection.account} {uiText("身份提交到", "to")}{" "}
          <span>{repositoryUrl}</span>
          {request ? ` · #${request.number}` : ""}
        </p>
        <fieldset disabled={locked}>
          {kind === "create" && (
            <>
              <label>
                {uiText("请求标题", "Request title")}
                <UiInput
                  autoFocus
                  value={title}
                  maxLength={255}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setConfirmed(false);
                  }}
                  required
                />
              </label>
              <div className="forge-write-branches">
                <label>
                  {uiText("已推送的源分支", "Pushed source branch")}
                  <UiInput
                    value={source}
                    maxLength={255}
                    onChange={(e) => {
                      setSource(e.target.value);
                      setConfirmed(false);
                    }}
                    required
                  />
                </label>
                <label>
                  {uiText("目标分支", "Target branch")}
                  <UiInput
                    value={target}
                    maxLength={255}
                    onChange={(e) => {
                      setTarget(e.target.value);
                      setConfirmed(false);
                    }}
                    required
                  />
                </label>
              </div>
              <label className="forge-write-confirm">
                <UiInput
                  type="checkbox"
                  disabled={connection.provider === "gitee"}
                  checked={draft}
                  onChange={(e) => {
                    setDraft(e.target.checked);
                    setConfirmed(false);
                  }}
                />
                {uiText("创建为草稿", "Create as draft")}
              </label>
            </>
          )}
          {kind === "review" && (
            <label>
              {uiText("评审结论", "Review verdict")}
              <Select
                label={uiText("评审结论", "Review verdict")}
                value={decision}
                options={
                  github
                    ? [
                        { value: "approve", label: uiText("通过评审", "Approve review") },
                        { value: "request_changes", label: uiText("请求修改", "Request changes") },
                        { value: "comment", label: uiText("仅提交评审意见", "Comment only") },
                      ]
                    : [{ value: "approve", label: uiText("批准此版本", "Approve this revision") }]
                }
                onValueChange={(value) => {
                  setDecision(value as typeof decision);
                  setConfirmed(false);
                }}
              />
            </label>
          )}
          {(kind === "create" || kind === "comment" || (kind === "review" && github)) && (
            <label>
              {kind === "create"
                ? uiText("请求说明", "Request description")
                : uiText("意见内容", "Comment")}
              <UiTextarea
                value={body}
                maxLength={60000}
                rows={6}
                onChange={(e) => {
                  setBody(e.target.value);
                  setConfirmed(false);
                }}
                required={kind === "comment" || (kind === "review" && decision !== "approve")}
              />
            </label>
          )}
          {kind === "review" && !github && (
            <p className="forge-muted">
              {uiText(
                "GitLab 审批遵循项目资格与认证要求。讨论意见请单独发表评论。",
                "GitLab approval follows the project's eligibility and sign-in requirements. Post discussion comments separately.",
              )}
            </p>
          )}
          {versioned && (
            <div className="forge-write-version">
              <span>
                {request?.sourceBranch} → {request?.targetBranch}
              </span>
              <code>
                {request?.headSha ||
                  uiText(
                    "尚未获得提交版本，请返回并刷新请求",
                    "The commit revision is unavailable. Return to the request and refresh it.",
                  )}
              </code>
            </div>
          )}
          {kind === "merge" && (
            <>
              {github && (
                <label>
                  {uiText("合并方式", "Merge method")}
                  <Select
                    label={uiText("合并方式", "Merge method")}
                    value={method}
                    options={[
                      { value: "merge", label: uiText("创建合并提交", "Create merge commit") },
                      { value: "squash", label: uiText("压缩合并", "Squash merge") },
                      { value: "rebase", label: uiText("变基合并", "Rebase merge") },
                    ]}
                    onValueChange={(value) => {
                      setMethod(value as typeof method);
                      setConfirmed(false);
                    }}
                  />
                </label>
              )}
              <p className="forge-muted">
                {github
                  ? uiText(
                      "遵循仓库分支保护和必需检查。",
                      "Branch protection and required checks apply.",
                    )
                  : uiText(
                      "使用项目合并策略，保留源分支。",
                      "Use the project merge policy and keep the source branch.",
                    )}
                {uiText(
                  "提交前重新核对目标分支，服务端校验源提交版本；平台不提供目标分支的原子条件锁，请避免同时在平台修改目标分支。",
                  "Verify the target branch before submitting. The server checks the source commit. The platform cannot lock the target branch for this operation, so avoid concurrent changes to it.",
                )}
              </p>
            </>
          )}
          <label className="forge-write-confirm">
            <UiInput
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {kind === "merge"
              ? uiText(
                  "已核对账号、请求、目标分支和提交版本，确认合并",
                  "I checked the account, request, target branch, and commit revision. Confirm merge.",
                )
              : uiText(
                  "已核对账号与内容，确认提交到平台",
                  "I checked the account and the content. Submit to the platform.",
                )}
          </label>
        </fieldset>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        {receipt && (
          <div className={`forge-write-result ${receipt.status}`} role="status">
            <strong>
              {receipt.status === "succeeded" && <Check size={15} />}
              {forgeWriteStatus(receipt.status)}
            </strong>
            <p>{receipt.message}</p>
            <UiButton
              type="button"
              className="text-button"
              onClick={() => openWorkspaceBrowser(receipt.url)}
            >
              <ExternalLink size={14} />
              {uiText("在平台查看", "View on platform")}
            </UiButton>
          </div>
        )}
        <div className="modal-actions">
          <UiButton type="button" className="secondary" onClick={onClose}>
            {receipt || attempt.current ? uiText("关闭", "Close") : uiText("取消", "Cancel")}
          </UiButton>
          {attempt.current ? (
            receipt?.status !== "succeeded" && (
              <UiButton
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void checkReceipt()}
              >
                {busy && <Loader2 size={15} className="spin" />}
                {uiText("核对本次回执", "Check operation receipt")}
              </UiButton>
            )
          ) : (
            <UiButton className="primary" disabled={busy || !valid || !confirmed}>
              {uiText("确认", "Confirm")}
              {forgeWriteLabel(kind)}
            </UiButton>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function ForgeWriteHistory({
  repositoryUrl,
  revision,
  visible = true,
}: {
  repositoryUrl: string;
  revision: number;
  visible?: boolean;
}) {
  const [rows, setRows] = useState<ForgeWriteReceipt[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState<ForgeWriteReceipt>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!visible) setAck(undefined);
  }, [visible]);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    void forgeClient
      .history(repositoryUrl)
      .then((r) => {
        if (live) setRows(r);
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [repositoryUrl, revision, refresh]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function acknowledge() {
    if (!ack || busy) return;
    setBusy(true);
    try {
      const r = await forgeClient.acknowledge(ack.commandId);
      if (alive.current) {
        setRows((rows) => rows.map((row) => (row.commandId === r.commandId ? r : row)));
        setAck(undefined);
      }
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <details className="forge-write-history">
      <summary>
        {uiText("操作记录", "Operation history")}
        {rows.some((r) => r.status === "uncertain" && !r.acknowledgedAt)
          ? uiText(" · 有待核对操作", " · Verification pending")
          : ""}
      </summary>
      <p className="forge-muted">
        {uiText(
          "最近 50 次本机提交；待核对操作不会自动重发。",
          "The most recent 50 local submissions. Operations awaiting verification are never retried automatically.",
        )}
      </p>
      <UiButton className="text-button" disabled={busy} onClick={() => setRefresh((r) => r + 1)}>
        {busy && <Loader2 size={14} className="spin" />}
        {uiText("刷新记录", "Refresh history")}
      </UiButton>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!busy && !rows.length && !error && (
        <p className="forge-muted">{uiText("暂无提交记录", "No submission records yet")}</p>
      )}
      {rows.map((r) => (
        <article key={r.commandId}>
          <header>
            <strong>
              {forgeWriteLabel(r.action)}
              {r.number ? ` #${r.number}` : ""}
            </strong>
            <span>
              {forgeWriteStatus(r.status)}
              {r.acknowledgedAt ? uiText(" · 已记录核对", " · Verification recorded") : ""}
            </span>
          </header>
          <small>
            {r.account} · {new Date(r.createdAt).toLocaleString(getUiLocale())}
          </small>
          <p>{r.message}</p>
          <div>
            <UiButton className="text-button" onClick={() => openWorkspaceBrowser(r.url)}>
              {uiText("在平台查看", "View on platform")}
            </UiButton>
            {r.status === "uncertain" && !r.acknowledgedAt && (
              <UiButton className="text-button" disabled={busy} onClick={() => setAck(r)}>
                {uiText("记录已核对", "Verification recorded")}
              </UiButton>
            )}
          </div>
        </article>
      ))}
      {ack && (
        <Modal
          title={uiText("记录平台核对", "Record platform verification")}
          onClose={() => setAck(undefined)}
        >
          <div className="forge-write-form">
            <p>
              {uiText("请先在平台检查", "Check on the platform whether the operation")}{" "}
              {ack.account} {uiText("的", "for")}
              {forgeWriteLabel(ack.action)}
              {ack.number ? ` #${ack.number}` : ""}
              {uiText("是否已生效。", "took effect.")}
            </p>
            <p className="forge-muted">
              {uiText(
                "此操作只记录你已核对，不会将待核对结果改成成功，也不会重发。若仍需提交，请重新创建操作并再次确认内容。",
                "This records that you checked the result. It leaves the pending result as-is and sends nothing again. If you need to submit, create a new operation and confirm its content.",
              )}
            </p>
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <div className="modal-actions">
              <UiButton className="secondary" onClick={() => setAck(undefined)}>
                {uiText("取消", "Cancel")}
              </UiButton>
              <UiButton className="primary" disabled={busy} onClick={() => void acknowledge()}>
                {uiText("已在平台核对", "Verified on platform")}
              </UiButton>
            </div>
          </div>
        </Modal>
      )}
    </details>
  );
}
