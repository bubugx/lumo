import { decryptPacket, encryptPacket } from "@lumo/protocol";
import type { PacketJob, PacketResult } from "./remote-packet";
import { limitSnapshot } from "./remoteSnapshot";

self.onmessage = ({ data }: MessageEvent<PacketJob>) => {
  const { id } = data;
  try {
    let value: unknown;
    switch (data.operation) {
      case "encode":
        value = encryptPacket(data.key, data.room, data.value, (size) =>
          crypto.getRandomValues(new Uint8Array(size)),
        );
        break;
      case "decode":
        value = decryptPacket(data.key, data.room, data.packet);
        break;
      case "trim":
        value = limitSnapshot(data.snapshot, data.selected);
        break;
    }
    self.postMessage({ id, value } satisfies PacketResult);
  } catch {
    self.postMessage({ id, failed: true } satisfies PacketResult);
  }
};
