import { useEffect, useMemo, useRef, useState } from "react";
import { diagnostic } from "./diagnostics";
import {
  executionOverview,
  filesFromToolBlocks,
  pendingFilePages,
  rememberInferredFiles,
  type OutputFile,
} from "./execution-overview";
import { readSnapshotBlocks } from "./snapshot-pages";
import {
  pendingSubagentPages,
  rememberSubagentRecords,
  sessionSubagents,
  subagentToolBlocks,
  type Subagent,
} from "./subagents";
import type { Message, ToolBlock } from "./types";

export type ToolScan = {
  page: Parameters<typeof readSnapshotBlocks>[0];
  files: boolean;
  subagents: boolean;
};
export type ToolScanResult = { files?: OutputFile[]; subagents?: ToolBlock[] };
type Listener = () => void;
const emptyOverview = executionOverview();
const emptySubagents: Subagent[] = [];
const active = new WeakMap<Message, { listeners: Set<Listener>; stop: () => void }>();

function pendingTools(message: Message) {
  return pendingFilePages(message) || pendingSubagentPages(message);
}

function start(key: Message, messages: Message[], listeners: Set<Listener>) {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let stopped = false;
  const stop = () => {
    stopped = true;
    worker?.terminate();
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    active.delete(key);
  };
  const finish = () => {
    stop();
    for (const listener of listeners) listener();
  };
  const remember = (message: Message, result: ToolScanResult) => {
    if (result.files) rememberInferredFiles(message, result.files);
    if (result.subagents) rememberSubagentRecords(message, result.subagents);
  };
  const scan = () => {
    const pending = messages.flatMap((message) => {
      const files = pendingFilePages(message);
      const subagents = pendingSubagentPages(message);
      const page = files || subagents;
      return page ? [{ message, scan: { page, files: !!files, subagents: !!subagents } }] : [];
    });
    if (!pending.length) return finish();
    const fallback = (index = 0) => {
      const next = pending[index];
      if (!next) return finish();
      timer = setTimeout(() => {
        try {
          const blocks = readSnapshotBlocks(next.scan.page);
          remember(next.message, {
            files: next.scan.files ? filesFromToolBlocks(blocks) : undefined,
            subagents: next.scan.subagents ? subagentToolBlocks(blocks) : undefined,
          });
          fallback(index + 1);
        } catch {
          stop();
          diagnostic("native_error", "conversation_tool_records");
        }
      }, 0);
    };
    const recover = () => {
      if (stopped) return;
      if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker?.terminate();
      worker = undefined;
      fallback();
    };
    try {
      worker = new Worker(new URL("./conversation-tool-records.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({ data }: MessageEvent<ToolScanResult[]>) => {
        if (stopped) return;
        pending.forEach(({ message }, index) => remember(message, data[index]));
        finish();
      };
      worker.onerror = (event) => {
        event.preventDefault();
        recover();
      };
      worker.onmessageerror = recover;
      worker.postMessage(pending.map(({ scan }) => scan));
    } catch {
      recover();
    }
  };
  // Discrete navigation can flush effects before paint. Recheck after the frame,
  // when the timeline has already opened the history it needs for display.
  frame = requestAnimationFrame(() => {
    timer = setTimeout(scan, 0);
  });
  return stop;
}

/** Share one scan of compressed history across panels, including while a live turn appends output. */
function useConversationToolRecords(messages: Message[] | undefined, needed: boolean) {
  const [revision, setRevision] = useState(0);
  const current = useRef(messages);
  current.current = messages;
  const key = needed ? messages?.find(pendingTools) : undefined;
  useEffect(() => {
    if (!key || !current.current) return;
    const listener: Listener = () => setRevision((value) => value + 1);
    const existing = active.get(key);
    const listeners = existing?.listeners ?? new Set<Listener>();
    listeners.add(listener);
    const job = existing ?? { listeners, stop: start(key, current.current, listeners) };
    active.set(key, job);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && active.get(key) === job) job.stop();
    };
  }, [key]);
  return revision;
}

export function useExecutionOverview(messages?: Message[]) {
  const revision = useConversationToolRecords(messages, !!messages?.some(pendingFilePages));
  return useMemo(
    () =>
      messages && !messages.some(pendingFilePages)
        ? executionOverview({ messages })
        : emptyOverview,
    [messages, revision],
  );
}

export function useSessionSubagents(messages?: Message[]) {
  const revision = useConversationToolRecords(messages, !!messages?.some(pendingSubagentPages));
  return useMemo(
    () =>
      messages && !messages.some(pendingSubagentPages)
        ? sessionSubagents({ messages })
        : emptySubagents,
    [messages, revision],
  );
}
