import { Button } from "@lumo/ui";

export function StartupScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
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
