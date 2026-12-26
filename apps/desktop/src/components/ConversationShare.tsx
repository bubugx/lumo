import { getLocale, t as translate } from "../lib/i18n";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowLeft, ArrowRight, Link2, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { Button, Checkbox, Empty, Input, confirmAction, message } from "@lumo/ui";
import { useShareDraft, useShareManager, type DraftMessage } from "@lumo/ui/conversation-share";
import { ShareSelection } from "@lumo/ui/share-selection";
import {
  shareExpiryLabel,
  shareLimits,
  shareLocalDateTime,
  shareMaxLifetimeMs,
  shareRoleLabel,
  shareUploadCapability,
  type ShareCall,
} from "@lumo/protocol/conversation-share";
import { devices } from "../lib/devices";
import { computerRequest, useComputerWorkspace } from "../lib/computer-workspace";
import { dispatchConversationShare } from "../lib/conversation-share";
import { useHub } from "../lib/store";
import { DateTimePicker } from "./DateTimePicker";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { ToolIconButton } from "./Tooltip";
import {
  ConversationShareMode,
  type ConversationShareTarget,
} from "../lib/conversation-share-mode";
import { MessageMarkdown } from "./MessageMarkdown";
import { AgentMark } from "./AgentMark";
import "./ConversationShare.less";

function shareCall(deviceId?: string): ShareCall {
  return async <T,>(method: string, args: Record<string, unknown> = {}) => {
    if (deviceId) return computerRequest<T>(deviceId, method, args);
    const { sessions, agents } = useHub.getState();
    return (await dispatchConversationShare(method, args, sessions, agents)) as T;
  };
}

async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    message(translate("已复制分享链接", "Share link copied"), "success");
  } catch {
    message(
      translate("无法自动复制，请手动选择链接。", "Select and copy the link manually."),
      "error",
    );
  }
}

function Expiry({
  value,
  onChange,
  label = translate("到期时间", "Due"),
  disabled,
  iconOnly,
}: {
  value: number;
  onChange: (value: number) => void;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const now = Date.now();
  return (
    <DateTimePicker
      value={shareLocalDateTime(value)}
      label={label}
      onChange={(local) => onChange(new Date(local).getTime())}
      min={new Date(now + 60000 - (now % 60000))}
      max={new Date(now + shareMaxLifetimeMs)}
      disabled={disabled}
      triggerIcon={iconOnly ? <Pencil size={16} /> : undefined}
    />
  );
}

function ShareMessage({
  row,
  text,
  raw,
  disabled,
  onMore,
}: {
  row: DraftMessage;
  text: string;
  raw: boolean;
  disabled: boolean;
  onMore: () => void;
}) {
  return (
    <article className="share-thread-row" data-share-row={row.id} data-role={row.role}>
      <div className="share-thread-message">
        <div className="share-thread-role">
          {row.role === "assistant" && (
            <AgentMark
              size={16}
              agent={row.agent && { id: row.agent.logo || "", name: row.agent.name }}
            />
          )}
          <span>{row.agent?.name || shareRoleLabel(row.role, translate)}</span>
        </div>
        <div className="share-thread-text" dir="auto">
          {raw ? (
            <div data-message-body style={{ whiteSpace: "pre-wrap" }}>
              {text}
            </div>
          ) : (
            <MessageMarkdown messageBody remote text={text} />
          )}
        </div>
        {row.truncated && (
          <Button disabled={disabled} className="plain" onClick={onMore}>
            {translate("读取剩余正文", "Reading remaining content")}
          </Button>
        )}
      </div>
    </article>
  );
}

export default function ConversationShare({
  target,
  onClose,
  children,
}: {
  target?: ConversationShareTarget;
  onClose: () => void;
  children: ReactNode;
}) {
  const draftTarget = useMemo(
    () =>
      target && {
        ...target,
        transport: target.deviceId
          ? devices
              .snapshotFor(target.deviceId)
              ?.snapshot.capabilities?.includes(shareUploadCapability)
            ? ("paired" as const)
            : ("legacy" as const)
          : undefined,
      },
    [target],
  );
  const draft = useShareDraft(shareCall(target?.deviceId), draftTarget, () => crypto.randomUUID());
  const [previewOwner, setPreviewOwner] = useState<ConversationShareTarget>();
  const preview = !!target && previewOwner === target;
  const showPreview = (next: boolean) => {
    window.getSelection()?.removeAllRanges();
    setPreviewOwner(next ? target : undefined);
  };
  useEffect(() => {
    if (!target || preview || draft.published) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        (event.target instanceof HTMLInputElement && event.target.type !== "checkbox")
      )
        return;
      if (window.getSelection()?.toString()) window.getSelection()?.removeAllRanges();
      else onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [target, preview, draft.published, onClose]);
  const mode = target ? { target, draft, preview, showPreview, close: onClose } : undefined;
  return (
    <ConversationShareMode.Provider value={mode}>
      {children}
      {mode && (preview || draft.published) && <SharePreview />}
    </ConversationShareMode.Provider>
  );
}

export function ShareSelectionHeader({ scroll }: { scroll: RefObject<HTMLDivElement | null> }) {
  const { draft, close } = useContext(ConversationShareMode)!;
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    cancel.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="share-selection-controls">
      <header className="share-toolbar">
        <strong>{translate("选择分享消息", "Select share messages")}</strong>
        <label className="share-toggle">
          <Checkbox
            role="switch"
            checked={draft.allSelected}
            disabled={draft.working || !draft.messages.length}
            onChange={() => void draft.toggleAll()}
          />
          {translate("全选消息", "Select all messages")}
        </label>
        <ToolIconButton
          ref={cancel}
          className="icon-button"
          tooltip={translate("取消分享", "Cancel Sharing")}
          onClick={close}
        >
          <X size={18} />
        </ToolIconButton>
      </header>
      <div className="share-range">
        <Button
          className="plain"
          disabled={!draft.started || draft.working}
          onClick={() => {
            const viewport = scroll.current;
            if (!viewport) return;
            const top = viewport.getBoundingClientRect().top;
            const bottom = viewport.getBoundingClientRect().bottom;
            const row = Array.from(
              viewport.querySelectorAll<HTMLElement>("article[data-share-row]"),
            ).find((element) => {
              const box = element.getBoundingClientRect();
              return box.bottom > top && box.top < bottom;
            });
            if (row?.dataset.shareRow) draft.includeFrom(row.dataset.shareRow);
          }}
        >
          {translate("从这里选到最后一条", "Pick the last one from here.")}
        </Button>
      </div>
    </div>
  );
}

export function ShareSelectionFooter() {
  const { draft, showPreview } = useContext(ConversationShareMode)!;
  return (
    <footer className="share-toolbar share-footer share-selection-controls">
      <span aria-live="polite">
        {draft.included.length
          ? translate("已选 {0} 条", "Selected {0} bar", draft.included.length)
          : translate("勾选消息，或选中文字进行遮盖", "Check the message or select text to cover")}
      </span>
      {(draft.error || (draft.included.length > 0 && draft.validation)) && (
        <span role="alert">{draft.error || draft.validation}</span>
      )}
      {!draft.started && draft.error && !draft.working && (
        <Button className="plain" onClick={() => void draft.readHistory("initial")}>
          {translate("重试", "Try again")}
        </Button>
      )}
      <Button
        className="primary"
        disabled={
          !draft.included.length || draft.working || draft.included.length > shareLimits.messages
        }
        onClick={() => showPreview(true)}
      >
        {translate("预览分享 ", "Preview Sharing ")}
        <ArrowRight size={16} />
      </Button>
    </footer>
  );
}

function SharePreview() {
  const { draft, showPreview, close: onClose } = useContext(ConversationShareMode)!;
  const [raw, setRaw] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  if (draft.published) {
    return (
      <Modal
        title={translate("分享链接已生成", "Share link generated")}
        className="share-dialog"
        onClose={onClose}
      >
        <div className="share-link-result">
          <p>
            {translate(
              "链接有效期至 {0}。",
              "This link expires on {0}.",
              shareExpiryLabel(draft.published.expiresAt, getLocale()),
            )}
          </p>
          <Input
            aria-label={translate("分享链接", "Share link")}
            readOnly
            value={draft.published.url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
        <div className="modal-actions">
          <Button className="secondary" onClick={onClose}>
            {translate("完成", "Done")}
          </Button>
          <Button className="primary" onClick={() => copyLink(draft.published!.url)}>
            {translate("复制链接", "Copy link")}
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="share-workbench"
      aria-label={translate("分享预览", "Share Preview")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        if (draft.working) return;
        if (window.getSelection()?.toString()) window.getSelection()?.removeAllRanges();
        else showPreview(false);
      }}
    >
      <header className="share-toolbar">
        <ToolIconButton
          className="icon-button"
          tooltip={translate("返回选择", "Return to Selection")}
          onClick={() => showPreview(false)}
          disabled={draft.working}
        >
          <ArrowLeft size={18} />
        </ToolIconButton>
        <strong>{translate("分享预览", "Share Preview")}</strong>
        <Button className="plain" onClick={() => setRaw(!raw)}>
          {raw
            ? translate("查看格式预览", "View format preview")
            : translate("核对发布原文", "Verify original post before publishing")}
        </Button>
        <ToolIconButton
          className="icon-button"
          tooltip={translate("取消分享", "Cancel Sharing")}
          onClick={onClose}
          disabled={draft.working}
        >
          <X size={18} />
        </ToolIconButton>
      </header>
      <div className="share-fields">
        <label>
          {translate("分享标题", "Share title")}
          <Input
            value={draft.title}
            maxLength={shareLimits.title}
            onChange={(event) => draft.setTitle(event.target.value)}
            disabled={draft.working}
          />
        </label>
        <div>
          <span>{translate("到期时间", "Due")}</span>
          <Expiry value={draft.expiresAt} onChange={draft.setExpiresAt} disabled={draft.working} />
        </div>
        {!!draft.title.trim() && draft.content.title !== draft.title.trim() && (
          <small>
            {translate("公开标题为 ", "Opened with title ")}
            {draft.content.title}
          </small>
        )}
        <small>
          {translate(
            "公开页按原文展示，包含 Markdown 标记和链接地址。",
            "The public page is displayed as original and contains Markdown tags and links.",
          )}
        </small>
      </div>
      <div className="share-scroll" data-share-scroll>
        <div className="share-thread" ref={thread}>
          {draft.included.map((row, index) => (
            <ShareMessage
              key={row.id}
              row={row}
              text={draft.content.messages[index].text}
              raw={raw}
              disabled={draft.working}
              onMore={() => void draft.readMore(row)}
            />
          ))}
          <ShareSelection
            host={thread}
            draft={draft}
            preview
            className="message-selection-actions share-selection-actions"
          />
        </div>
      </div>
      <footer className="share-toolbar share-footer">
        <span>
          {translate("已选 ", "Selected ")}
          {draft.included.length}
          {translate(" 条", " 0 items")}
        </span>
        {(draft.error || (draft.included.length > 0 && draft.validation)) && (
          <span role="alert">{draft.error || draft.validation}</span>
        )}
        <Button
          className="primary"
          disabled={draft.working || !!draft.validation}
          onClick={() => void draft.publish()}
        >
          <Link2 size={16} />
          {draft.working
            ? translate("发布中…", "Publishing…")
            : translate("发布分享", "Publish Share")}
        </Button>
      </footer>
    </section>
  );
}

function ManagedLinks({ deviceId }: { deviceId?: string }) {
  const list = useShareManager(shareCall(deviceId));
  return (
    <div className="share-management">
      <div className="share-management-heading">
        <span>
          {list.shares
            ? translate("{0} 条分享", "Shared links: {0}", list.shares.length)
            : translate("分享记录", "Sharing history")}
        </span>
        <ToolIconButton
          disabled={list.working}
          className="icon-button"
          tooltip={translate("刷新分享", "Refresh shared links")}
          onClick={() => void list.refresh()}
        >
          <RefreshCw size={16} />
        </ToolIconButton>
      </div>
      {list.error && <p role="alert">{list.error}</p>}
      {list.working && !list.shares && (
        <p role="status">{translate("正在读取分享…", "Loading shared links…")}</p>
      )}
      {!list.error && list.shares?.length === 0 && (
        <Empty image={<Link2 />} title={translate("暂无分享链接", "No shared links")} />
      )}
      {list.shares?.map((row) => (
        <section key={row.id} className="share-record">
          <div className="share-record-info">
            <strong title={row.title}>{row.title}</strong>
            <p>
              {row.closed ? translate("已关闭 · ", "Closed · ") : ""}
              {row.messages}
              {translate(" 条消息 · 到期于 ", " • Expired on ")}
              {shareExpiryLabel(row.expiresAt, getLocale())}
            </p>
          </div>
          <div className="share-record-actions">
            <ToolIconButton
              className="icon-button share-record-delete"
              tooltip={translate("删除分享", "Delete Share")}
              disabled={list.working}
              onClick={async () => {
                if (
                  await confirmAction(
                    translate(
                      "删除后，访问此链接将显示 404。",
                      "When deleted, access to this link will be shown at 404.",
                    ),
                    {
                      title: translate("删除分享", "Delete Share"),
                      confirmText: translate("删除", "Delete"),
                      danger: true,
                    },
                  )
                )
                  await list.remove(row.id);
              }}
            >
              <Trash2 size={16} />
            </ToolIconButton>
            <Expiry
              iconOnly
              label={translate("编辑到期时间", "Edit Due Time")}
              disabled={list.working || row.closed}
              value={row.expiresAt}
              onChange={(expiry) => void list.update(row.id, expiry)}
            />
            <Button
              className="secondary"
              disabled={list.working || row.closed}
              onClick={() => copyLink(row.url)}
            >
              {translate("复制链接", "Copy link")}
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

export function ConversationShareManager() {
  const computers = useComputerWorkspace((state) => state.computers);
  const availableComputers = computers.filter((device) => device.status === "connected");
  const [source, setSource] = useState("local");
  if (source !== "local" && !availableComputers.some((device) => device.id === source))
    setSource("local");
  return (
    <section className="share-settings-content">
      <header className="settings-heading share-settings-heading">
        <div>
          <h1>{translate("分享管理", "Conversation Share Management")}</h1>
        </div>
        {!!availableComputers.length && (
          <Select
            className="share-device-select"
            label={translate("分享所在设备", "Share the device")}
            value={source}
            onValueChange={setSource}
            options={[
              { value: "local", label: translate("本机", "Local") },
              ...availableComputers.map((device) => ({ value: device.id, label: device.name })),
            ]}
          />
        )}
      </header>
      <ManagedLinks key={source} deviceId={source === "local" ? undefined : source} />
    </section>
  );
}
