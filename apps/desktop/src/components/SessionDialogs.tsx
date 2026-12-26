import { t as translate } from "../lib/i18n";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { DeploymentContext } from "./DeploymentPicker";
import { Modal } from "./Modal";
import { useHub } from "../lib/store";
import type { SessionDialog } from "./SessionActions";
import { sessionBusy } from "../lib/sessions";
import { useScopeDismiss } from "../lib/overlay-scope";
export function SessionDialogs() {
  const renameSession = useHub((state) => state.renameSession);
  const removeSession = useHub((state) => state.removeSession);
  const [dialog, setDialog] = useState<SessionDialog | null>(null);
  useScopeDismiss(() => setDialog(null));
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const session = useHub((state) =>
    dialog ? state.sessions.find((t) => t.id === dialog.id) : undefined,
  );
  useEffect(() => {
    const listener = (event: Event) => {
      const data = (event as CustomEvent<SessionDialog>).detail;
      const current = useHub.getState().sessions.find((t) => t.id === data?.id);
      if (!current || !["rename", "delete", "deployment"].includes(data.kind)) return;
      setName(current.name);
      setDialog(data);
    };
    window.addEventListener("lumo:session-dialog", listener);
    return () => window.removeEventListener("lumo:session-dialog", listener);
  }, []);
  useEffect(() => {
    if (dialog?.kind === "rename")
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.select();
      });
  }, [dialog]);
  if (!dialog || !session) return null;
  return (
    <Modal
      title={
        dialog.kind === "rename"
          ? translate("重命名会话", "Rename Session")
          : dialog.kind === "deployment"
            ? translate("会话部署环境", "Session deployment environment")
            : translate("永久删除会话", "Computer Session Context · Permanently Delete Session")
      }
      onClose={() => setDialog(null)}
    >
      {dialog.kind === "deployment" ? (
        <DeploymentContext sessionId={session.id} />
      ) : dialog.kind === "rename" ? (
        <form
          className="session-dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || name.trim().length > 120) return;
            renameSession(session.id, name);
            setDialog(null);
          }}
        >
          <p>{translate("使用简短、容易辨认的名称。", "Use short, easily identifiable names.")}</p>
          <UiInput
            ref={input}
            aria-label={translate("会话名称", "Session Name")}
            autoFocus
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="session-dialog-actions">
            <UiButton type="button" className="secondary" onClick={() => setDialog(null)}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton className="primary" disabled={!name.trim()}>
              {translate("保存", "Save")}
            </UiButton>
          </div>
        </form>
      ) : (
        <div className="session-dialog-form">
          <p>
            {translate("将永久删除「", "Delete Permanently ")}
            {session.name}
            {translate(
              "」在 Lumo 中的会话记录，此操作无法撤销。项目文件会保留。",
              "Session records in Lumo, this operation cannot be undone. Project files will be retained.",
            )}
          </p>
          {sessionBusy(session) && (
            <p className="form-hint">
              {translate("请先停止正在执行的任务。", "Please stop the currently running task before proceeding.")}
            </p>
          )}
          <div className="session-dialog-actions">
            <UiButton className="secondary" onClick={() => setDialog(null)}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary danger"
              disabled={sessionBusy(session)}
              onClick={() => {
                removeSession(session.id);
                setDialog(null);
              }}
            >
              {translate("永久删除", "Permanently delete")}
            </UiButton>
          </div>
        </div>
      )}
    </Modal>
  );
}
