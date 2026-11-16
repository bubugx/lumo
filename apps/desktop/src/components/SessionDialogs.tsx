import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { DeploymentContext } from "./DeploymentPicker";
import { Modal } from "./Modal";
import { useHub } from "../lib/store";
import type { SessionDialog } from "./SessionActions";
import { sessionBusy } from "../lib/sessions";
import { useScopeDismiss } from "../lib/overlay-scope";
export function SessionDialogs() {
  const renameSession = useHub(state => state.renameSession);
  const removeSession = useHub(state => state.removeSession);
  const [dialog, setDialog] = useState<SessionDialog | null>(null);
  useScopeDismiss(() => setDialog(null));
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const session = useHub(state => dialog ? state.sessions.find(t => t.id === dialog.id) : undefined);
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
      title={dialog.kind === "rename" ? "重命名会话" : dialog.kind === "deployment" ? "会话部署环境" : "永久删除会话"}
      onClose={() => setDialog(null)}
    >
      {dialog.kind === "deployment" ? <DeploymentContext sessionId={session.id} /> : dialog.kind === "rename" ? (
        <form
          className="session-dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || name.trim().length > 120) return;
            renameSession(session.id, name);
            setDialog(null);
          }}
        >
          <p>使用简短、容易辨认的名称。</p>
          <UiInput
            ref={input}
            aria-label="会话名称"
            autoFocus
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="session-dialog-actions">
            <UiButton
              type="button"
              className="secondary"
              onClick={() => setDialog(null)}
            >
              取消
            </UiButton>
            <UiButton className="primary" disabled={!name.trim()}>
              保存
            </UiButton>
          </div>
        </form>
      ) : (
        <div className="session-dialog-form">
          <p>
            将永久删除「{session.name}」在 Lumo
            中的会话记录，此操作无法撤销。项目文件会保留。
          </p>
          {sessionBusy(session) && (
            <p className="form-error">请先停止正在执行的任务。</p>
          )}
          <div className="session-dialog-actions">
            <UiButton className="secondary" onClick={() => setDialog(null)}>
              取消
            </UiButton>
            <UiButton
              className="primary delete-session-confirm"
              disabled={sessionBusy(session)}
              onClick={() => {
                removeSession(session.id);
                setDialog(null);
              }}
            >
              永久删除
            </UiButton>
          </div>
        </div>
      )}
    </Modal>
  );
}
