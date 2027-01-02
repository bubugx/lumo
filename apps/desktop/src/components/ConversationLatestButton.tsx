import { Button } from "@lumo/ui";
import { ArrowDown } from "lucide-react";
import { t } from "../lib/i18n";

export function ConversationLatestButton({
  busy = false,
  onClick,
}: {
  busy?: boolean;
  onClick: () => void;
}) {
  const label = t("滚动到最新消息", "Scroll to the latest message");
  return (
    <Button
      className={`conversation-bottom${busy ? " working" : ""}`}
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      {busy && (
        <span className="scroll-working" aria-label={t("正在执行", "Running")}>
          <i />
          <i />
          <i />
        </span>
      )}
      <ArrowDown size={17} className="scroll-arrow" aria-hidden="true" />
    </Button>
  );
}
