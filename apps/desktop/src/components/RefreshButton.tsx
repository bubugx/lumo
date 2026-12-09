import { Button } from "@lumo/ui";
import { RefreshCw } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { ToolIconButton } from "./Tooltip";

export function RefreshButton({
  onRefresh,
  loading,
  size = 14,
  disabled,
  children,
  className = "icon-button",
  title,
  tooltipSide,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick"> & {
  onRefresh: () => void | Promise<unknown>;
  loading?: boolean;
  size?: number;
  tooltipSide?: ComponentProps<typeof ToolIconButton>["tooltipSide"];
}) {
  const inProgress = useRef(false);
  const [running, setRunning] = useState(false);
  const busy = running || loading;
  const buttonProps = {
    type: "button" as const,
    ...props,
    className: `refresh-button ${className}`,
    "aria-busy": !!busy,
    disabled: disabled || busy,
    onClick: async () => {
      if (inProgress.current) return;
      inProgress.current = true;
      setRunning(true);
      try {
        const feedback = new Promise(resolve => setTimeout(resolve, 560));
        const [result] = await Promise.allSettled([Promise.resolve().then(onRefresh), feedback]);
        if (result.status === "rejected") useHub.getState().notify(errorText(result.reason));
      } finally {
        inProgress.current = false;
        setRunning(false);
      }
    },
  };
  const icon = <>
      <span className="refresh-button-icon" aria-hidden="true"><RefreshCw size={size} /></span>
      {children}
  </>;
  return title
    ? <ToolIconButton {...buttonProps} tooltip={title} tooltipSide={tooltipSide}>{icon}</ToolIconButton>
    : <Button {...buttonProps}>{icon}</Button>;
}
