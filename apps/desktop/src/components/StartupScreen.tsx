import { Button } from "@lumo/ui";
import { useEffect } from "react";
import { startupPhase } from "../lib/startup";
import type { StartupPreview } from "../lib/types";

export function StartupScreen({ error, onRetry, preview }: { error: string; onRetry: () => void; preview?: StartupPreview }) {
  useEffect(() => {
    if (!preview || error) return;
    const frame = requestAnimationFrame(() => startupPhase("conversation_preview"));
    return () => cancelAnimationFrame(frame);
  }, [error, preview]);
  if (preview && !error) return (
    <main className="startup-screen startup-conversation" aria-busy="true" data-tauri-drag-region>
      <aside aria-label="会话列表">
        <ul>
          {preview.navigation.map(session => (
            <li key={session.id} aria-current={session.id === preview.id ? "true" : undefined}>{session.name}</li>
          ))}
        </ul>
      </aside>
      <section aria-label="当前会话">
        <h1>{preview.name}</h1>
        {preview.messages.map(message => (
          <article key={message.id}>
            <b>{message.name}</b>
            <p>{message.text}</p>
          </article>
        ))}
        <p role="status">正在恢复会话…</p>
      </section>
    </main>
  );
  return (
    <main
      className="startup-screen"
      role={error ? undefined : "status"}
      aria-label={error ? undefined : "正在启动 Lumo"}
      data-tauri-drag-region
    >
      <div className="startup-mark" aria-hidden="true">
        L
      </div>
      <strong>Lumo</strong>
      {error ? (
        <>
          <p role="alert">无法恢复工作空间。{error}</p>
          <Button onClick={onRetry}>重试</Button>
        </>
      ) : <p>正在准备你的工作空间…</p>}
    </main>
  );
}
