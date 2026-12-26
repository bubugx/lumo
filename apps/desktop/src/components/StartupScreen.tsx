import { t as translate } from "../lib/i18n";
import { Button, MessageFeedback } from "@lumo/ui";
export function StartupScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <main
      className="startup-screen"
      role={error ? undefined : "status"}
      aria-label={error ? undefined : translate("正在启动 Lumo", "Startup Screen Starting Lumo")}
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
          <p>
            {translate(
              "无法恢复工作空间，请重试。",
              "Workspace cannot be recovered, please retry.",
            )}
          </p>
          <Button className="secondary" onClick={onRetry}>
            {translate("重试", "Try again")}
          </Button>
        </>
      ) : (
        <p>{translate("正在准备你的工作空间…", "Startup Screen Initializing your workspace…")}</p>
      )}
    </main>
  );
}
