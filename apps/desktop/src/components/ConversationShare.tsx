import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowRight, Link2, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { Button, Checkbox, Input, confirmAction, message } from "@lumo/ui";
import {
  shareTextParts,
  useShareDraft,
  useShareManager,
  type DraftMessage,
  type ShareDraftTarget,
} from "@lumo/ui/conversation-share";
import { hasShareTextSelection, ShareSelection } from "@lumo/ui/share-selection";
import {
  shareExpiryLabel,
  shareLimits,
  shareLocalDateTime,
  shareMaxLifetimeMs,
  shareRoleLabels,
  shareUploadCapability,
  type ShareCall,
} from "@lumo/protocol/conversation-share";
import { devices } from "../lib/devices";
import { computerRequest } from "../lib/computer-workspace";
import { dispatchConversationShare } from "../lib/conversation-share";
import { useHub } from "../lib/store";
import { DateTimePicker } from "./DateTimePicker";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { ToolIconButton } from "./Tooltip";
import "./ConversationShare.less";

export type ConversationShareTarget = Omit<ShareDraftTarget, "transport"> & { deviceId?: string };

function shareCall(deviceId?: string): ShareCall {
  return async <T,>(method: string, args: Record<string, unknown> = {}) =>
    deviceId
      ? computerRequest<T>(deviceId, method, args)
      : ((await dispatchConversationShare(method, args, useHub.getState().sessions)) as T);
}

function copyLink(url: string) {
  void navigator.clipboard.writeText(url).then(
    () => message("已复制分享链接", "success"),
    () => message("无法自动复制，请手动选择链接。", "error"),
  );
}

function Expiry({
  value,
  onChange,
  label = "到期时间",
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
  preview,
  disabled,
  onInclude,
  onMore,
}: {
  row: DraftMessage;
  preview: boolean;
  disabled: boolean;
  onInclude: () => void;
  onMore: () => void;
}) {
  const label = shareRoleLabels[row.role];
  return (
    <article
      className="share-thread-row"
      data-share-row={row.id}
      data-role={row.role}
      data-selectable={!preview || undefined}
      data-checked={(!preview && row.included) || undefined}
      onClick={(event) => {
        if (
          !preview &&
          !disabled &&
          !(event.target as Element).closest("button, input") &&
          !hasShareTextSelection(row.id)
        )
          onInclude();
      }}
    >
      {!preview && (
        <Checkbox
          checked={row.included}
          disabled={disabled}
          onChange={onInclude}
          aria-label={`选择这条${label}消息`}
        />
      )}
      <div className="share-thread-message">
        <div className="share-thread-role">{label}</div>
        <div className="share-thread-text" data-share-text={row.id} dir="auto">
          {shareTextParts(row, preview).map((part, index) =>
            part.marked || part.masked ? (
              <mark key={index} className={part.masked ? "share-removed" : "share-marked"}>
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )}
        </div>
        {row.truncated && (
          <Button disabled={disabled} className="plain" onClick={onMore}>
            读取剩余正文
          </Button>
        )}
      </div>
    </article>
  );
}

export default function ConversationShare({
  target,
  onClose,
}: {
  target: ConversationShareTarget;
  onClose: () => void;
}) {
  const transport = target.deviceId
    ? devices.snapshotFor(target.deviceId)?.snapshot.capabilities?.includes(shareUploadCapability)
      ? "paired"
      : "legacy"
    : undefined;
  const draft = useShareDraft(shareCall(target.deviceId), { ...target, transport }, () =>
    crypto.randomUUID(),
  );
  const [preview, setPreview] = useState(false);
  const [boundary, setBoundary] = useState("");
  const panel = useRef<HTMLElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const selectionScroll = useRef<number>(undefined);
  const firstSelection = useRef(true);
  const resetPreview = useRef(false);
  const prepend = useRef<{ height: number; top: number }>(undefined);
  const rows = preview ? draft.included : draft.messages;

  useLayoutEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  function updateBoundary() {
    const viewport = scroll.current;
    if (!viewport || preview) return;
    const top = viewport.getBoundingClientRect().top;
    const row = Array.from(viewport.querySelectorAll<HTMLElement>("[data-share-row]")).find(
      (node) => node.getBoundingClientRect().bottom > top + 1,
    );
    setBoundary(row?.dataset.shareRow || "");
  }

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node || !draft.started || draft.working) return;
    if (preview) {
      if (resetPreview.current) {
        node.scrollTop = 0;
        resetPreview.current = false;
      }
    } else if (firstSelection.current) {
      firstSelection.current = false;
      const anchor = Array.from(node.querySelectorAll<HTMLElement>("[data-share-row]")).find(
        (row) => row.dataset.shareRow === target.anchorId,
      );
      const naturalTop =
        anchor && anchor.getBoundingClientRect().top - node.getBoundingClientRect().top;
      node.scrollTop = naturalTop ?? node.scrollHeight;
    } else if (selectionScroll.current !== undefined) {
      node.scrollTop = selectionScroll.current;
      selectionScroll.current = undefined;
    } else if (prepend.current) {
      node.scrollTop = prepend.current.top + node.scrollHeight - prepend.current.height;
      prepend.current = undefined;
    }
    updateBoundary();
  }, [preview, draft.started, draft.working, rows.length]);

  const move = (next: boolean) => {
    window.getSelection()?.removeAllRanges();
    if (next && scroll.current) {
      selectionScroll.current = scroll.current.scrollTop;
      resetPreview.current = true;
    }
    setPreview(next);
  };

  if (draft.published) {
    return (
      <Modal title="分享链接已生成" className="share-dialog" onClose={onClose}>
        <div className="share-link-result">
          <p>链接有效期至 {shareExpiryLabel(draft.published.expiresAt)}。</p>
          <Input
            aria-label="分享链接"
            readOnly
            value={draft.published.url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
        <div className="modal-actions">
          <Button className="secondary" onClick={onClose}>
            完成
          </Button>
          <Button className="primary" onClick={() => copyLink(draft.published!.url)}>
            复制链接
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
      aria-label={preview ? "分享预览" : "选择分享消息"}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (preview && draft.working) return;
          if (window.getSelection()?.toString()) window.getSelection()?.removeAllRanges();
          else if (preview) move(false);
          else onClose();
        }
      }}
    >
      <header className="share-toolbar">
        {preview && (
          <ToolIconButton
            className="icon-button"
            tooltip="返回选择"
            onClick={() => move(false)}
            disabled={draft.working}
          >
            <ArrowLeft size={18} />
          </ToolIconButton>
        )}
        <strong>{preview ? "分享预览" : "选择消息"}</strong>
        {!preview && (
          <label className="share-toggle">
            <Checkbox
              role="switch"
              checked={draft.allSelected}
              disabled={draft.working || !rows.length}
              onChange={() => {
                if (draft.previous && scroll.current)
                  prepend.current = {
                    height: scroll.current.scrollHeight,
                    top: scroll.current.scrollTop,
                  };
                void draft.toggleAll();
              }}
            />
            全选消息
          </label>
        )}
        <ToolIconButton
          className="icon-button"
          tooltip="取消分享"
          onClick={onClose}
          disabled={preview && draft.working}
        >
          <X size={18} />
        </ToolIconButton>
      </header>
      {preview ? (
        <div className="share-fields">
          <label>
            分享标题
            <Input
              value={draft.title}
              maxLength={shareLimits.title}
              onChange={(event) => draft.setTitle(event.target.value)}
              disabled={draft.working}
            />
          </label>
          <div>
            <span>到期时间</span>
            <Expiry
              value={draft.expiresAt}
              onChange={draft.setExpiresAt}
              disabled={draft.working}
            />
          </div>
          {!!draft.title.trim() && draft.content.title !== draft.title.trim() && (
            <small>公开标题为 {draft.content.title}</small>
          )}
        </div>
      ) : (
        <div className="share-range">
          <Button
            className="plain"
            disabled={!boundary || draft.working}
            onClick={() => draft.includeFrom(boundary)}
          >
            从此处选到末尾
          </Button>
        </div>
      )}
      <div className="share-scroll" ref={scroll} onScroll={updateBoundary} data-share-scroll>
        <div className="share-thread" ref={thread} key={preview ? "preview" : "select"}>
          {!preview && draft.previous && (
            <Button
              className="plain share-older"
              disabled={draft.working}
              onClick={() => {
                if (scroll.current)
                  prepend.current = {
                    height: scroll.current.scrollHeight,
                    top: scroll.current.scrollTop,
                  };
                void draft.readHistory();
              }}
            >
              加载更早的消息
            </Button>
          )}
          {!rows.length && (
            <p className="share-empty" role="status">
              {draft.working ? "正在读取消息…" : draft.error ? "消息读取失败" : "暂无可分享的消息"}
            </p>
          )}
          {rows.map((row) => (
            <ShareMessage
              key={row.id}
              row={row}
              preview={preview}
              disabled={draft.working}
              onInclude={() => draft.include(row.id, !row.included)}
              onMore={() => void draft.readMore(row)}
            />
          ))}
          <ShareSelection
            host={thread}
            className="message-selection-actions share-selection-actions"
            onEdit={(id, selection, mode) => {
              if (!draft.working) draft.edit(id, selection, mode, preview);
            }}
          />
        </div>
      </div>
      <footer className="share-toolbar share-footer">
        <span>
          {draft.included.length
            ? `已选 ${draft.included.length} 条`
            : "可直接点击消息，或选中文字遮盖"}
        </span>
        {(draft.error || (draft.included.length > 0 && draft.validation)) && (
          <span role="alert">{draft.error || draft.validation}</span>
        )}
        {!draft.started && draft.error && !draft.working && (
          <Button className="plain" onClick={() => void draft.readHistory("initial")}>
            重试
          </Button>
        )}
        {preview ? (
          <Button
            className="primary"
            disabled={draft.working || !!draft.validation}
            onClick={() => void draft.publish()}
          >
            <Link2 size={16} />
            {draft.working ? "发布中…" : "发布分享"}
          </Button>
        ) : (
          <Button
            className="primary"
            disabled={
              !draft.included.length ||
              draft.working ||
              draft.included.length > shareLimits.messages
            }
            onClick={() => move(true)}
          >
            预览分享
            <ArrowRight size={16} />
          </Button>
        )}
      </footer>
    </section>
  );
}

function ManagedLinks({ deviceId }: { deviceId?: string }) {
  const list = useShareManager(shareCall(deviceId));
  return (
    <div className="share-management">
      <div className="share-management-heading">
        <span>{list.shares ? `${list.shares.length} 条分享` : "分享记录"}</span>
        <ToolIconButton
          disabled={list.working}
          className="icon-button"
          tooltip="刷新分享"
          onClick={() => void list.refresh()}
        >
          <RefreshCw size={16} />
        </ToolIconButton>
      </div>
      {list.error && <p role="alert">{list.error}</p>}
      {list.working && !list.shares && <p role="status">正在读取分享…</p>}
      {list.shares?.length === 0 && <p>暂无分享链接</p>}
      {list.shares?.map((row) => (
        <section key={row.id} className="share-record">
          <div className="share-record-info">
            <strong title={row.title}>{row.title}</strong>
            <p>
              {row.closed ? "已关闭 · " : ""}
              {row.messages} 条消息 · 到期于 {shareExpiryLabel(row.expiresAt)}
            </p>
          </div>
          <div className="share-record-actions">
            <ToolIconButton
              className="icon-button share-record-delete"
              tooltip="删除分享"
              disabled={list.working}
              onClick={async () => {
                if (
                  await confirmAction("删除后，访问此链接将显示 404。", {
                    title: "删除分享",
                    confirmText: "删除",
                    danger: true,
                  })
                )
                  await list.remove(row.id);
              }}
            >
              <Trash2 size={16} />
            </ToolIconButton>
            <Expiry
              iconOnly
              label="编辑到期时间"
              disabled={list.working || row.closed}
              value={row.expiresAt}
              onChange={(expiry) => void list.update(row.id, expiry)}
            />
            <Button
              className="secondary"
              disabled={list.working || row.closed}
              onClick={() => copyLink(row.url)}
            >
              复制链接
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

export function ConversationShareManager() {
  const state = useSyncExternalStore(
    (change) => devices.subscribe(change),
    () => devices.state,
  );
  const [source, setSource] = useState("local");
  return (
    <div className="share-settings-content">
      {state.devices?.length ? (
        <Select
          label="分享所在设备"
          value={source}
          onValueChange={setSource}
          options={[
            { value: "local", label: "本机" },
            ...state.devices.map((device) => ({
              value: device.id,
              label: device.name,
              disabled: device.status !== "connected",
            })),
          ]}
        />
      ) : null}
      <ManagedLinks key={source} deviceId={source === "local" ? undefined : source} />
    </div>
  );
}
