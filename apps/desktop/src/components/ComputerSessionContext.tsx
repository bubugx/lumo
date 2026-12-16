import * as Context from "@radix-ui/react-context-menu";
import { Button, Input, MessageFeedback, confirmAction } from "@lumo/ui";
import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { NavigationSession } from "../lib/navigation-sessions";
import { manageComputerSession } from "../lib/computer-workspace";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { Modal } from "./Modal";

export function ComputerSessionContext({
  session,
  children,
}: {
  session: NavigationSession;
  children: ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(session.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const run = (action: "pin" | "archive" | "restore" | "delete") => {
    void (async () => {
      if (
        action === "delete" &&
        !(await confirmAction(
          `将永久删除「${session.name}」在执行电脑上的会话记录，项目文件保留。`,
          { title: "永久删除会话", confirmText: "永久删除", danger: true },
        ))
      )
        return;
      await manageComputerSession(session.id, action);
    })().catch((error) => useHub.getState().notify(errorText(error)));
  };
  return (
    <>
      <Context.Root>
        <Context.Trigger asChild>{children}</Context.Trigger>
        <Context.Portal>
          <Context.Content className="menu-content session-menu" collisionPadding={10}>
            <Context.Item className="menu-item session-menu-item" onSelect={() => run("pin")}>
              {session.pinnedAt ? <PinOff size={15} /> : <Pin size={15} />}
              <span>{session.pinnedAt ? "取消固定会话" : "固定会话"}</span>
            </Context.Item>
            <Context.Item
              className="menu-item session-menu-item"
              onSelect={() => {
                setName(session.name);
                setError("");
                setTimeout(() => setRenaming(true), 0);
              }}
            >
              <Pencil size={15} />
              <span>重命名会话…</span>
            </Context.Item>
            <Context.Item
              className="menu-item session-menu-item"
              disabled={session.busy}
              onSelect={() => run(session.archivedAt ? "restore" : "archive")}
            >
              {session.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}
              <span>{session.archivedAt ? "恢复会话" : "归档会话"}</span>
            </Context.Item>
            <Context.Separator className="menu-separator" />
            <Context.Item
              className="menu-item session-menu-item danger"
              disabled={session.busy}
              onSelect={() => run("delete")}
            >
              <Trash2 size={15} />
              <span>永久删除</span>
            </Context.Item>
          </Context.Content>
        </Context.Portal>
      </Context.Root>
      {renaming && (
        <Modal
          title="重命名会话"
          onClose={() => {
            if (!saving) setRenaming(false);
          }}
        >
          <form
            className="session-dialog-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving || !name.trim()) return;
              setSaving(true);
              setError("");
              try {
                await manageComputerSession(session.id, "pin", name.trim());
                setRenaming(false);
              } catch (error) {
                setError(errorText(error));
              } finally {
                setSaving(false);
              }
            }}
          >
            <p>使用简短、容易辨认的名称。</p>
            <Input
              autoFocus
              aria-label="会话名称"
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {error && <MessageFeedback>{error}</MessageFeedback>}
            <div className="session-dialog-actions">
              <Button
                className="secondary"
                type="button"
                onClick={() => setRenaming(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button className="primary" loading={saving} disabled={saving || !name.trim()}>
                保存
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
