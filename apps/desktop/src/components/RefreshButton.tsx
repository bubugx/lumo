import { Button } from "@lumo/ui";
import { RefreshCw } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";

export function RefreshButton({
  onRefresh,
  loading,
  size = 14,
  disabled,
  children,
  className = "icon-button",
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick"> & {
  onRefresh: () => void | Promise<unknown>;
  loading?: boolean;
  size?: number;
}) {
  const inProgress = useRef(false);
  const [running, setRunning] = useState(false);
  const busy = running || loading;
  return (
    <Button
      type="button"
      aria-label={props.title}
      {...props}
      className={`refresh-button ${className}`}
      aria-busy={!!busy}
      disabled={disabled || busy}
      onClick={async () => {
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
      }}
    >
      <span className="refresh-button-icon" aria-hidden="true"><RefreshCw size={size} /></span>
      {children}
    </Button>
  );
}
