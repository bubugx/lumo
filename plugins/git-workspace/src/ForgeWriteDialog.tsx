import { Button as UiButton, Input as UiInput, Textarea as UiTextarea, MessageFeedback } from "@lumo/ui";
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
  const [decision, setDecision] = useState<
    "approve" | "request_changes" | "comment"
  >("approve");
  const [method, setMethod] = useState<
    "merge" | "squash" | "rebase" | "project"
  >(github ? "merge" : "project");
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
      !!(
        title.trim() &&
        source.trim() &&
        target.trim() &&
        source !== target
      )) &&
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
          `${errorText(e)}。未获得可靠回执，请核对本次操作记录及平台结果，勿重复提交。`,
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
      const result = rows.find(
        (row) => row.commandId === attempt.current!.commandId,
      );
      if (result) {
        setError("");
        receive(result);
      } else
        setError(
          "本机尚无本次操作回执；这不能证明远端未执行。请先检查平台结果，再决定是否新建操作。",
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
          以 {connection.account} 身份提交到 <span>{repositoryUrl}</span>
          {request ? ` · #${request.number}` : ""}
        </p>
        <fieldset disabled={locked}>
          {kind === "create" && (
            <>
              <label>
                请求标题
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
                  已推送的源分支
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
                  目标分支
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
                创建为草稿
              </label>
            </>
          )}
          {kind === "review" && (
            <label>
              评审结论
              <Select
                label="评审结论"
                value={decision}
                options={
                  github
                    ? [
                        { value: "approve", label: "通过评审" },
                        { value: "request_changes", label: "请求修改" },
                        { value: "comment", label: "仅提交评审意见" },
                      ]
                    : [{ value: "approve", label: "批准此版本" }]
                }
                onValueChange={(value) => {
                  setDecision(value as typeof decision);
                  setConfirmed(false);
                }}
              />
            </label>
          )}
          {(kind === "create" ||
            kind === "comment" ||
            (kind === "review" && github)) && (
            <label>
              {kind === "create" ? "请求说明" : "意见内容"}
              <UiTextarea
                value={body}
                maxLength={60000}
                rows={6}
                onChange={(e) => {
                  setBody(e.target.value);
                  setConfirmed(false);
                }}
                required={
                  kind === "comment" ||
                  (kind === "review" && decision !== "approve")
                }
              />
            </label>
          )}
          {kind === "review" && !github && (
            <p className="forge-muted">
              GitLab 审批遵循项目资格与认证要求。讨论意见请单独发表评论。
            </p>
          )}
          {versioned && (
            <div className="forge-write-version">
              <span>
                {request?.sourceBranch} → {request?.targetBranch}
              </span>
              <code>
                {request?.headSha || "尚未获得提交版本，请返回并刷新请求"}
              </code>
            </div>
          )}
          {kind === "merge" && (
            <>
              {github && (
                <label>
                  合并方式
                  <Select
                    label="合并方式"
                    value={method}
                    options={[
                      { value: "merge", label: "创建合并提交" },
                      { value: "squash", label: "压缩合并" },
                      { value: "rebase", label: "变基合并" },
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
                  ? "遵循仓库分支保护和必需检查。"
                  : "使用项目合并策略，保留源分支。"}
                提交前重新核对目标分支，服务端校验源提交版本；平台不提供目标分支的原子条件锁，请避免同时在平台修改目标分支。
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
              ? "已核对账号、请求、目标分支和提交版本，确认合并"
              : "已核对账号与内容，确认提交到平台"}
          </label>
        </fieldset>
        {error && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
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
              在平台查看
            </UiButton>
          </div>
        )}
        <div className="modal-actions">
          <UiButton type="button" className="secondary" onClick={onClose}>
            {receipt || attempt.current ? "关闭" : "取消"}
          </UiButton>
          {attempt.current ? (
            receipt?.status !== "succeeded" && (
              <UiButton
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void checkReceipt()}
              >
                {busy && <Loader2 size={15} className="spin" />}核对本次回执
              </UiButton>
            )
          ) : (
            <UiButton className="primary" disabled={busy || !valid || !confirmed}>
              确认{forgeWriteLabel(kind)}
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
        setRows((rows) =>
          rows.map((row) => (row.commandId === r.commandId ? r : row)),
        );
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
        操作记录
        {rows.some((r) => r.status === "uncertain" && !r.acknowledgedAt)
          ? " · 有待核对操作"
          : ""}
      </summary>
      <p className="forge-muted">
        最近 50 次本机提交；待核对操作不会自动重发。
      </p>
      <UiButton
        className="text-button"
        disabled={busy}
        onClick={() => setRefresh((r) => r + 1)}
      >
        {busy && <Loader2 size={14} className="spin" />}刷新记录
      </UiButton>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
      {!busy && !rows.length && !error && (
        <p className="forge-muted">暂无提交记录</p>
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
              {r.acknowledgedAt ? " · 已记录核对" : ""}
            </span>
          </header>
          <small>
            {r.account} · {new Date(r.createdAt).toLocaleString("zh-CN")}
          </small>
          <p>{r.message}</p>
          <div>
            <UiButton
              className="text-button"
              onClick={() => openWorkspaceBrowser(r.url)}
            >
              在平台查看
            </UiButton>
            {r.status === "uncertain" && !r.acknowledgedAt && (
              <UiButton
                className="text-button"
                disabled={busy}
                onClick={() => setAck(r)}
              >
                记录已核对
              </UiButton>
            )}
          </div>
        </article>
      ))}
      {ack && (
        <Modal title="记录平台核对" onClose={() => setAck(undefined)}>
          <div className="forge-write-form">
            <p>
              请先在平台检查 {ack.account} 的{forgeWriteLabel(ack.action)}
              {ack.number ? ` #${ack.number}` : ""}是否已生效。
            </p>
            <p className="forge-muted">
              此操作只记录你已核对，不会将待核对结果改成成功，也不会重发。若仍需提交，请重新创建操作并再次确认内容。
            </p>
            {error && (
              <MessageFeedback>{error}</MessageFeedback>
            )}
            <div className="modal-actions">
              <UiButton className="secondary" onClick={() => setAck(undefined)}>
                取消
              </UiButton>
              <UiButton
                className="primary"
                disabled={busy}
                onClick={() => void acknowledge()}
              >
                已在平台核对
              </UiButton>
            </div>
          </div>
        </Modal>
      )}
    </details>
  );
}
