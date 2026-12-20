import { useEffect, useRef, useState } from "react";
import { advanceLumoMotion, lumoMotionState, type LumoWork } from "@lumo/protocol/lumo";

export function useLumoMotion(
  scope: string,
  parent: { status: string; queueCount?: number; queuePaused?: boolean } | undefined,
  work: Pick<LumoWork, "id" | "status">[],
) {
  const input = useRef({ scope, parent, work });
  input.current = { scope, parent, work };
  const signature = JSON.stringify([
    scope,
    parent?.status,
    parent?.queueCount,
    parent?.queuePaused,
    work.map((item) => [item.id, item.status]),
  ]);
  const [frame, setFrame] = useState(() =>
    advanceLumoMotion(undefined, scope, parent, work, Date.now()),
  );
  useEffect(() => {
    const value = input.current;
    setFrame((previous) =>
      advanceLumoMotion(previous, value.scope, value.parent, value.work, Date.now()),
    );
  }, [signature]);
  useEffect(() => {
    if (!frame.until) return;
    const timer = setTimeout(
      () => {
        const value = input.current;
        setFrame((previous) =>
          advanceLumoMotion(previous, value.scope, value.parent, value.work, Date.now()),
        );
      },
      Math.max(0, frame.until - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [frame.until]);
  return frame.scope === scope ? frame.state : lumoMotionState(parent, work);
}
