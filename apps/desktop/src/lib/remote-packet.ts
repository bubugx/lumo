import { decryptPacket, encryptPacket, type Packet } from "@lumo/protocol";
import { limitSnapshot } from "./remoteSnapshot";

type PacketOperation =
  | { operation: "encode"; key: string; room: string; value: unknown }
  | { operation: "decode"; key: string; room: string; packet: Packet }
  | { operation: "trim"; snapshot: Parameters<typeof limitSnapshot>[0]; selected: string };

export type PacketJob = PacketOperation & { id: number };
export type PacketResult = { id: number } & ({ value: unknown } | { failed: true });
export class RemotePacketUnavailable extends Error {}
const startupFailure = new RemotePacketUnavailable("远程消息处理线程不可用，请重试");

function runPacketOperation(job: PacketOperation) {
  if (job.operation === "trim") return limitSnapshot(job.snapshot, job.selected);
  return job.operation === "encode"
    ? encryptPacket(job.key, job.room, job.value, (size) =>
        crypto.getRandomValues(new Uint8Array(size)),
      )
    : decryptPacket(job.key, job.room, job.packet);
}

const pending = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
let worker: Worker | undefined;
let workerUnavailable = false;
let sequence = 0;

function resetWorker(active: Worker, error = new RemotePacketUnavailable(startupFailure.message)) {
  if (worker !== active) return;
  worker = undefined;
  active.terminate();
  for (const job of pending.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  pending.clear();
}

function openWorker() {
  const active = new Worker(new URL("./remote-packet.worker.ts", import.meta.url), {
    type: "module",
  });
  let replied = false;
  active.onmessage = ({ data }: MessageEvent<PacketResult>) => {
    if (worker !== active) return;
    const job = pending.get(data.id);
    if (!job) return;
    replied = true;
    pending.delete(data.id);
    clearTimeout(job.timer);
    if ("failed" in data) job.reject(Error("远程消息处理失败"));
    else job.resolve(data.value);
  };
  active.onerror = (event) => {
    event.preventDefault();
    if (worker !== active) return;
    if (!replied) {
      workerUnavailable = true;
      resetWorker(active, startupFailure);
    } else resetWorker(active);
  };
  active.onmessageerror = () => resetWorker(active);
  return active;
}

async function packetOperation(job: PacketOperation): Promise<unknown> {
  if (typeof Worker === "undefined" || workerUnavailable) return runPacketOperation(job);
  // Multiple paired devices share one worker. Bound queued payload copies
  // when a peer sends faster than this host can process them.
  if (pending.size >= 32) throw new RemotePacketUnavailable("远程消息处理中，请稍后重试");
  let active: Worker;
  try {
    active = worker ??= openWorker();
  } catch {
    workerUnavailable = true;
    return runPacketOperation(job);
  }
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resetWorker(active), 30_000);
    pending.set(id, { resolve, reject, timer });
    try {
      active.postMessage({ ...job, id } satisfies PacketJob);
    } catch {
      pending.delete(id);
      clearTimeout(timer);
      reject(new RemotePacketUnavailable("远程消息无法交给处理线程，请重试"));
    }
  }).catch((error: unknown) => {
    // A WebView can expose Worker while refusing to load module workers.
    if (error === startupFailure) return runPacketOperation(job);
    throw error;
  });
}

export function encodeRemotePacket(key: string, room: string, value: unknown) {
  return packetOperation({ operation: "encode", key, room, value }) as Promise<Packet>;
}

export function decodeRemotePacket(key: string, room: string, packet: Packet) {
  return packetOperation({ operation: "decode", key, room, packet });
}

export function trimRemoteSnapshot<T extends Parameters<typeof limitSnapshot>[0]>(
  snapshot: T,
  selected: string,
) {
  return packetOperation({ operation: "trim", snapshot, selected }) as Promise<
    T & { truncated?: boolean }
  >;
}
