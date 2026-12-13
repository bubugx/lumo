import { Button, MessageFeedback } from "@lumo/ui";
export function StartupScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <main
      className="startup-screen"
      role={error ? undefined : "status"}
      aria-label={error ? undefined : "正在启动 Lumo"}
      data-tauri-drag-region
    >
      <img
        className="startup-mark"
        src="/mascot/lumo.png"
        alt=""
        aria-hidden="true"
        width={96}
        height={96}
        draggable={false}
        fetchPriority="high"
      />
      <strong>Lumo</strong>
      {error ? (
        <>
          <MessageFeedback>{error}</MessageFeedback>
          <p>无法恢复工作空间，请重试。</p>
          <Button className="secondary" onClick={onRetry}>
            重试
          </Button>
        </>
      ) : (
        <p>正在准备你的工作空间…</p>
      )}
    </main>
  );
}
