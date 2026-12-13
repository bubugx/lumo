import type { ComponentProps, ReactNode } from "react";
import { Button } from "@lumo/ui";
import { ArrowUp, Square } from "lucide-react";

/** Shared composer chrome for new messages and edits at their original position. */
export function ComposerSurface({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={className ? `composer ${className}` : "composer"}>{children}</div>;
}
export function ComposerSendButton({
  busy = false,
  ...props
}: ComponentProps<typeof Button> & { busy?: boolean }) {
  return (
    <Button
      className="send-button"
      title={busy ? "停止任务" : "发送任务"}
      aria-label={busy ? "停止任务" : "发送任务"}
      {...props}
    >
      {busy ? <Square size={15} fill="currentColor" /> : <ArrowUp size={19} />}
    </Button>
  );
}
