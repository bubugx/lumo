import { Button } from "@lumo/ui";
import { ChevronDown, ChevronRight, FileDiff, Undo2 } from "lucide-react";
import { useState } from "react";
import {
  filePathParts,
  messageFilePreviewLimit,
  summarizeFileChanges,
} from "@lumo/protocol/message-files";
import { errorText } from "../lib/bridge";
import { useConversationSource } from "../lib/conversation-source";
import { openArtifact } from "../lib/file-preview";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import type { Message } from "../lib/types";
import { FileTypeIcon } from "./FileTypeIcon";
import { TaskCheckpoints } from "./TaskCheckpoints";

export function MessageFileChanges({
  message,
  sessionId,
  cwd,
}: {
  message: Message;
  sessionId?: string;
  cwd?: string;
}) {
  const source = useConversationSource();
  const [expanded, setExpanded] = useState(false);
  const [reading, setReading] = useState(false);
  const [remote, setRemote] = useState<{
    key: string;
    files: NonNullable<Message["fileChanges"]>;
  }>();
  const initial = message.fileChanges || [];
  const count = source ? (message.fileChangeCount ?? initial.length) : initial.length;
  const key = source ? JSON.stringify([source.session.id, message.id, count, initial]) : "";
  const files = remote?.key === key ? remote.files : initial;
  const hasMore = files.length < count;
  const totals = message.fileChangeSummary ?? (hasMore ? undefined : summarizeFileChanges(files));
  const visible = expanded ? files : files.slice(0, messageFilePreviewLimit);
  const view = (path: string) =>
    openArtifact(path, true, sessionId, "user", message.runId, message.id);

  async function loadMore() {
    if (!source?.online || reading) return;
    setReading(true);
    try {
      const page = await source.readChanges(message.id, files.length);
      if (
        page.total !== count ||
        !page.changes.length ||
        (page.nextOffset ?? count) !== files.length + page.changes.length
      )
        throw Error(
          t("文件变更已更新，请刷新后重试。", "File changes were updated. Refresh and retry."),
        );
      setRemote({ key, files: [...files, ...page.changes] });
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setReading(false);
    }
  }

  if (!initial.length) return null;
  return (
    <section
      className="message-changes"
      aria-label={t("本次文件变更", "File changes from this run")}
    >
      <header>
        <div className="message-change-heading">
          <span className="message-change-symbol" aria-hidden="true">
            <FileDiff size={19} />
          </span>
          <div>
            <strong>{t("已编辑 {0} 个文件", "Files edited: {0}", count)}</strong>
            {totals && (
              <div className="message-change-totals">
                <ins>+{totals.additions}</ins>
                <del>−{totals.deletions}</del>
              </div>
            )}
          </div>
        </div>
        <div className="message-change-actions">
          {cwd && message.runId && sessionId ? (
            <TaskCheckpoints cwd={cwd} sessionId={sessionId} runId={message.runId} undo />
          ) : (
            <Button
              className="message-change-undo"
              disabled
              title={t("撤销需要本机 Git 文件检查点", "Undo requires a local Git file checkpoint")}
            >
              <Undo2 size={14} aria-hidden="true" />
              {t("撤销", "Undo")}
            </Button>
          )}
          <Button className="message-change-review" onClick={() => view(initial[0].path)}>
            {t("查看变更", "View changes")}
          </Button>
        </div>
      </header>
      {visible.map((file) => {
        const { directory, name } = filePathParts(file.path);
        return (
          <Button
            key={file.path}
            className="message-change-row"
            title={file.path}
            data-message-file={!message.deviceExecution ? file.path : undefined}
            data-message-file-deleted={file.status === "D" ? "" : undefined}
            onClick={() => view(file.path)}
          >
            <FileTypeIcon path={file.path} size={15} />
            <span className="message-change-path">
              <span>{directory}</span>
              {name}
            </span>
            {typeof file.additions === "number" && <ins>+{file.additions}</ins>}
            {typeof file.deletions === "number" && <del>−{file.deletions}</del>}
          </Button>
        );
      })}
      {count > messageFilePreviewLimit && (
        <Button
          className="changes-expand"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
            if (!expanded && hasMore && files === initial) void loadMore();
          }}
        >
          {expanded
            ? t("收起文件", "Collapse files")
            : t("再显示 {0} 个文件", "Show {0} more files", count - visible.length)}
          {expanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </Button>
      )}
      {source && expanded && hasMore && (
        <Button
          className="changes-expand"
          disabled={!source.online}
          loading={reading}
          onClick={() => void loadMore()}
        >
          {t("加载更多变更", "Load more changes")}
        </Button>
      )}
    </section>
  );
}
