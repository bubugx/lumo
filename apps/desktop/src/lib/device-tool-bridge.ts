import { listen } from "@tauri-apps/api/event";
import { call, errorText } from "./bridge";
import { handleDeviceTool } from "./device-conversation";
let started = false;
export async function initDeviceToolBridge() {
  if (started) return;
  started = true;
  try {
    await listen<{
      id: string;
      sessionId: string;
      runId?: string;
      method: string;
      args: Record<string, unknown>;
    }>(
      "device-agent-tool",
      async ({ payload }) => {
        try {
          const result = await handleDeviceTool(
            payload.sessionId,
            payload.method,
            payload.args,
            payload.runId,
          );
          await call("device_tool_reply", { id: payload.id, result });
        } catch (error) {
          await call("device_tool_reply", { id: payload.id, error: errorText(error) }).catch(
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
