import { call } from "./bridge";
import { devices } from "./devices";
import { useHub } from "./store";
import { projectTeam, type TeamView } from "./host-team";
import type { DeviceTask } from "@lumo/protocol/coordination";
import type { NativeCollaboration } from "./collaboration-data";

const receiving = new Map<string, Promise<string[]>>();
export async function trackDeviceExecution(sessionId: string, task: DeviceTask) {
  if (!task.execution?.isolated || !task.execution.workflowId) return;
  const view = await call<TeamView>("host_collaboration_track_remote", {
    id: task.execution.workflowId,
    sessionId,
    localTaskId: task.execution.taskId,
    localAttemptId: task.execution.sourceAttemptId,
    deviceTaskId: task.id,
    deviceId: task.deviceId,
    remoteSessionId: task.sessionId,
    status: task.status,
  });
  const hub = useHub.getState();
  hub.update({
    sessions: projectTeam(hub.sessions, {
      kind: "team.state",
      sessionId,
      data: view as unknown as Record<string, unknown>,
    }),
  });
}
/** Fetch immutable remote output only after its task completed. Import is
 * idempotent and never writes the user's target working directory. */
export function receiveDeviceArtifacts(
  sessionId: string,
  task: DeviceTask,
  includeCheckpoints = false,
) {
  if (!task.execution?.isolated || (!includeCheckpoints && task.status !== "completed"))
    return Promise.resolve([]);
  const key = `${task.id}:${includeCheckpoints}`;
  const existing = receiving.get(key);
  if (existing) return existing;
  const work = receive(sessionId, task, includeCheckpoints).finally(() => receiving.delete(key));
  receiving.set(key, work);
  return work;
}
async function receive(sessionId: string, task: DeviceTask, includeCheckpoints: boolean) {
  const hub = useHub.getState();
  const session = hub.sessions.find((s) => s.id === sessionId);
  const run = session?.teamRun;
  const execution = task.execution;
  if (
    !session ||
    !run ||
    run.id !== execution?.workflowId ||
    !execution.sourceAttemptId ||
    !run.collaboration?.attempts.some(
      (a) => a.attemptId === execution.sourceAttemptId && a.taskId === execution.taskId,
    )
  )
    throw Error("来源任务执行已变化，远端成果保留在原电脑，请重新核对");
  const descriptor = await devices.requestToDevice<{
    workflowId: string;
    sessionId: string;
    manifests: NativeCollaboration["manifests"];
  }>(task.deviceId, "device_task_artifacts", { taskId: task.id });
  if (
    descriptor.sessionId !== task.sessionId ||
    !Array.isArray(descriptor.manifests) ||
    descriptor.manifests.length > 512
  )
    throw Error("远端成果身份无效");
  const imported: string[] = [];
  for (const manifest of descriptor.manifests) {
    if (!includeCheckpoints && (!manifest.succeeded || manifest.checkpoint)) continue;
    let offset = 0,
      bundleBase64 = "";
    for (let page = 0; page < 1000; page++) {
      const chunk = await devices.requestToDevice<{ data: string; nextOffset: number | null }>(
        task.deviceId,
        "device_task_bundle",
        { taskId: task.id, manifestId: manifest.id, offset },
      );
      if (
        typeof chunk.data !== "string" ||
        chunk.data.length > 32000 ||
        (chunk.nextOffset !== null &&
          (!Number.isSafeInteger(chunk.nextOffset) || chunk.nextOffset <= offset))
      )
        throw Error("远端成果包分页无效");
      bundleBase64 += chunk.data;
      if (bundleBase64.length > 28 * 1024 * 1024)
        throw Error("远端成果超过传输上限，请通过授权Git远端接收");
      if (chunk.nextOffset === null) break;
      offset = chunk.nextOffset;
      if (page === 999) throw Error("远端成果包不完整");
    }
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${task.id}:${manifest.id}`)),
    );
    const commandId =
      "import-" + [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const latest = useHub.getState().sessions.find((s) => s.id === sessionId);
    if (latest?.teamRun?.id !== run.id) throw Error("本机协作任务已切换，成果未附到新任务");
    const view = await call<TeamView>("host_collaboration_import", {
      commandId,
      id: run.id,
      sessionId,
      source: {
        deviceId: task.deviceId,
        workflowId: descriptor.workflowId,
        taskId: manifest.taskId,
        attemptId: manifest.attemptId,
        sessionId: descriptor.sessionId,
        localTaskId: execution.taskId,
        localAttemptId: execution.sourceAttemptId,
        deviceTaskId: task.id,
      },
      manifest,
      bundleBase64,
    });
    const state = useHub.getState();
    state.update({
      sessions: projectTeam(state.sessions, {
        kind: "team.state",
        sessionId,
        data: view as unknown as Record<string, unknown>,
      }),
    });
    await useHub.getState().save();
    imported.push(manifest.id);
  }
  if (!imported.length && !includeCheckpoints)
    throw Error("远端已结束，但尚无成功的版本化成果；不能据此宣布代码交付");
  return imported;
}
