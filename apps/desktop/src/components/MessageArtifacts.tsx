import { t as translate } from "../lib/i18n";
import { messageFilePreviewLimit } from "@lumo/protocol/message-files";
import { useEffect, useMemo, useState } from "react";
import { useConversationSource } from "../lib/conversation-source";
import { desktop } from "../lib/bridge";
import { artifactInventory, cachedArtifactInventory } from "../lib/artifact-inventory";
import { useHub } from "../lib/store";
import { Button } from "@lumo/ui";
import { ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import type { Message } from "../lib/types";
import { artifactFiles, runMessageArtifacts, type MessageArtifact } from "../lib/message-artifacts";
import { openArtifact } from "../lib/file-preview";
import { FileTypeIcon } from "./FileTypeIcon";
export function MessageArtifacts({ message, sessionId }: { message: Message; sessionId: string }) {
  const source = useConversationSource();
  const session = source?.session || useHub.getState().sessions.find((t) => t.id === sessionId);
  const [loaded, setLoaded] = useState<{
    key: string;
    files: MessageArtifact[];
  }>();
  const [expanded, setExpanded] = useState(false);
  const cwd = useHub((s) => {
    const session = s.sessions.find((t) => t.id === sessionId);
    return (
      session?.directory || s.workspaces.find((w) => w.id === session?.workspaceId)?.path || ""
    );
  });
  const candidates = runMessageArtifacts(message, session, desktop ? "" : cwd) || [];
  const paths = JSON.stringify(candidates.map((f) => f.path));
  const query = useMemo(
    () => ({ cwd, sessionId, runId: message.runId || null, paths: JSON.parse(paths) as string[] }),
    [cwd, sessionId, message.runId, paths],
  );
  const key = JSON.stringify(query);
  const entries = source ? undefined : cachedArtifactInventory(query);
  const cached = useMemo(
    () => (entries ? artifactFiles(entries.map((entry) => entry.path)) : undefined),
    [entries],
  );
  useEffect(() => {
    let active = true;
    if (source || !desktop || !cwd || message.status === "thinking") return;
    if (cachedArtifactInventory(query, true)) return;
    const timer = setTimeout(() => {
      void artifactInventory(query)
        .then((entries) => {
          if (!active) return;
          setLoaded({
            key,
            files: artifactFiles(entries.map((entry) => entry.path)),
          });
        })
        .catch(() => {
          if (active) setLoaded({ key, files: [] });
        });
    }, 80);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, key, message.status, message.time]);
  const artifacts = source
    ? source.artifacts.get(message.id) || []
    : desktop
      ? cached || (loaded?.key === key ? loaded.files : [])
      : candidates;
  if (!artifacts.length || message.status === "thinking") return null;
  return (
    <section className="message-artifacts" aria-label={translate("交付产物", "Deliverables")}>
      <div className="message-artifacts-heading">
        {translate("文件产物", "Output files")}
        <span>{artifacts.length}</span>
      </div>
      {(expanded ? artifacts : artifacts.slice(0, messageFilePreviewLimit)).map((file) => (
        <Button
          key={file.path}
          className="message-artifact-card"
          title={file.path}
          data-message-file={file.path}
          onClick={() => openArtifact(file.path, false, sessionId, "user", undefined, message.id)}
        >
          <span className="message-artifact-icon">
            <FileTypeIcon path={file.path} size={22} />
          </span>
          <span className="message-artifact-name">
            {file.name}
            <small>{file.extension}</small>
          </span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
      ))}
      {artifacts.length > messageFilePreviewLimit && (
        <Button
          className="changes-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? translate("收起产物", "Collapse outputs")
            : translate(
                "再显示 {0} 个产物",
                "Show {0} more outputs",
                artifacts.length - messageFilePreviewLimit,
              )}
          {expanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </Button>
      )}
    </section>
  );
}
