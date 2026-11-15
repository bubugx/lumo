export function StartupScreen() {
  return (
    <main
      className="startup-screen"
      role="status"
      aria-label="正在启动 Lumo"
      data-tauri-drag-region
    >
      <div className="startup-mark" aria-hidden="true">
        L
      </div>
      <strong>Lumo</strong>
      <p>正在准备你的工作空间…</p>
    </main>
  );
}
