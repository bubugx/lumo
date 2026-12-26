import { t as translate } from "../lib/i18n";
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
          translate(
            "将永久删除「{0}」在执行电脑上的会话记录，项目文件保留。",
            "The {0} session record on the computer will be permanently deleted and the item file retained.",
            session.name,
          ),
          {
            title: translate("永久删除会话", "Computer Session Context · Permanently Delete Session"),
            confirmText: translate("永久删除", "Permanently delete"),
            danger: true,
          },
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
              <span>
                {session.pinnedAt
                  ? translate("取消固定会话", "Cancel a fixed session")
                  : translate("固定会话", "Pin session")}
              </span>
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
              <span>{translate("重命名会话…", "Rename Session...")}</span>
            </Context.Item>
            <Context.Item
              className="menu-item session-menu-item"
              disabled={session.busy}
              onSelect={() => run(session.archivedAt ? "restore" : "archive")}
            >
              {session.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}
              <span>
                {session.archivedAt
                  ? translate("恢复会话", "Restore Session")
                  : translate("归档会话", "Archived sessions")}
              </span>
            </Context.Item>
            <Context.Separator className="menu-separator" />
            <Context.Item
              className="menu-item session-menu-item danger"
              disabled={session.busy}
              onSelect={() => run("delete")}
            >
              <Trash2 size={15} />
              <span>{translate("永久删除", "Permanently delete")}</span>
            </Context.Item>
          </Context.Content>
        </Context.Portal>
      </Context.Root>
      {renaming && (
        <Modal
          title={translate("重命名会话", "Rename Session")}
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
            <p>
              {translate("使用简短、容易辨认的名称。", "Use short, easily identifiable names.")}
            </p>
            <Input
              autoFocus
              aria-label={translate("会话名称", "Session Name")}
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
                {translate("取消", "Cancel")}
              </Button>
              <Button className="primary" loading={saving} disabled={saving || !name.trim()}>
                {translate("保存", "Save")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
