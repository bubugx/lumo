import { decodeSnapshotBytes } from "./snapshot-bytes";
import type { DecodedPart } from "./snapshot-decoding";

const send = (part: DecodedPart) => self.postMessage(part);

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const snapshot = await decodeSnapshotBytes<{ sessions?: unknown[] } | null>(data);
    const sessions = snapshot?.sessions;
    let count = 0;
    if (snapshot && Array.isArray(sessions)) {
      // Reassign in place to preserve property order. Send the header last so
      // a failed or interrupted decode cannot publish a partial workspace.
      snapshot.sessions = [];
      count = sessions.length;
      for (const session of sessions) send({ session });
    }
    send({ snapshot, count });
  } catch {
    send({ failed: true });
  }
};
