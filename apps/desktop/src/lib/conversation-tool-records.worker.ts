import { filesFromToolBlocks } from "./execution-overview";
import { readSnapshotBlocks } from "./snapshot-pages";
import { subagentToolBlocks } from "./subagents";
import type { ToolScan, ToolScanResult } from "./use-conversation-tool-records";

self.onmessage = ({ data }: MessageEvent<ToolScan[]>) => {
  const result = data.map(({ page, files, subagents }): ToolScanResult => {
    const blocks = readSnapshotBlocks(page);
    return {
      files: files ? filesFromToolBlocks(blocks) : undefined,
      subagents: subagents ? subagentToolBlocks(blocks) : undefined,
    };
  });
  self.postMessage(result);
};
