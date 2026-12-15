import { listen } from "@tauri-apps/api/event";
import { call, errorText } from "./bridge";
import { manageTaskCenter } from "./task-center";
let started = false;
export async function initScheduleToolBridge() {
  if (started) return;
  started = true;
  try {
    await listen<{
      id: string;
      expiresAt: number;
      scheduleId: string;
      draft: Record<string, unknown>;
    }>(
      "schedule-agent-tool",
      async ({ payload }) => {
        try {
          if (Date.now() >= payload.expiresAt) throw Error("计划创建请求已过期");
          const result = await manageTaskCenter("schedule_action", {
            action: "create",
            id: payload.scheduleId,
            draft: payload.draft,
          });
          await call("schedule_tool_reply", { id: payload.id, result });
        } catch (error) {
          await call("schedule_tool_reply", { id: payload.id, error: errorText(error) }).catch(
            () => {},
          );
        }
      },
      { target: "main" },
    );
  } catch (error) {
    started = false;
    throw error;
  }
}
