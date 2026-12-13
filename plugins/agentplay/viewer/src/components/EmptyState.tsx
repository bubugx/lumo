import { Empty } from "@lumo/ui";
import { ChartLine as Activity } from "@phosphor-icons/react";
import type { ReactNode } from "react";

/** Adapter for existing viewer callers; preserves a contextual icon. */
interface EmptyStateProps {
  title: string;
  description: string;
  /** Legacy caller hint retained for API compatibility; an activity icon is the fallback. */
  icon?: ReactNode;
  action?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}
export function EmptyState({
  title,
  description,
  icon,
  action,
  size = "md",
  className,
}: EmptyStateProps) {
  return (
    <Empty
      image={icon || <Activity />}
      title={title}
      description={description}
      size={size === "sm" ? "compact" : "default"}
      className={className}
    >
      {action}
    </Empty>
  );
}
