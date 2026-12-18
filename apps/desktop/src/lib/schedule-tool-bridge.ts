import { listen } from "@tauri-apps/api/event";
import { call, errorText } from "./bridge";
import { manageAgentResource } from "./agent-resource-management";
let started = false;
export async function initScheduleToolBridge() {
  if (started) return;
  started = true;
  try {
    await listen<{
      id: string;
      expiresAt: number;
      sessionId: string;
      method: string;
      args: Record<string, unknown>;
    }>(
      "schedule-agent-tool",
      async ({ payload }) => {
        try {
          if (Date.now() >= payload.expiresAt) throw Error("资源管理请求已过期");
          const result = await manageAgentResource(payload.method, payload.args, payload.sessionId);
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
