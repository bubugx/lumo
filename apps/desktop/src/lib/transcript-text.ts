import { call } from "./bridge";
import type { ToolBlock } from "./types";
const pending = new Map<string, Promise<string>>();
/** Share only in-flight reads. Expanded multi-megabyte strings are released
 * when the detail closes, rather than accumulating in a global UI cache. */
export function readTranscriptBlock(block: ToolBlock): Promise<ToolBlock> {
  if (!block.textSource) return Promise.resolve(block);
  let job = pending.get(block.textSource);
  if (!job) {
    const hash = block.textSource;
    job = call<string>("read_transcript_text", { hash }).finally(() =>
      pending.delete(hash),
    );
    pending.set(hash, job);
  }
  return job.then((text) => ({ ...block, text }));
}
