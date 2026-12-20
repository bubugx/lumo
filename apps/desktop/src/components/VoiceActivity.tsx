import { Button } from "@lumo/ui";
import { ArrowUpRight, X } from "lucide-react";
import type { VoiceOutput } from "../lib/voice-output";

export function VoiceActivity({
  output,
  action,
}: {
  output: VoiceOutput;
  action: (action: string) => void;
}) {
  return (
    <section
      className="voice-activity"
      aria-label={output.autoSubmit ? "Lumo 管家回执" : "Agent 输出"}
      aria-busy={output.pending}
    >
      <header>
        <strong role="status">
          <span
            className={output.pending ? "voice-activity-dot is-pending" : "voice-activity-dot"}
          />
          {output.status}
        </strong>
        <Button
          type="button"
          title="收起浮窗"
          aria-label="收起浮窗"
          onClick={() => action("cancel")}
        >
          <X size={14} />
        </Button>
      </header>
      <div className="voice-activity-text" tabIndex={0}>
        {output.text}
      </div>
      <Button type="button" className="voice-activity-open" onClick={() => action("open-session")}>
        {output.autoSubmit ? "打开 Lumo 管家" : "查看完整会话"}
        <ArrowUpRight size={13} />
      </Button>
    </section>
  );
}
