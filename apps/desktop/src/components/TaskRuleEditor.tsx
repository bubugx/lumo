import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import type { RemoteComposerCatalog } from "@lumo/protocol/remote-types";
import { errorText } from "../lib/bridge";
import { computerRequest, useComputerConnection } from "../lib/computer-workspace";
import { resourceMentions, type MentionCandidate } from "../lib/mention-suggestions";
import { useHub } from "../lib/store";
import { RichEditor } from "./RichEditor";
import { ComposerSurface } from "./ComposerSurface";

/** Computer-wide rules can reference the same shared resources in every project. */
export function TaskRuleEditor({
  value,
  disabled,
  deviceId,
  onChange,
}: {
  value: string;
  disabled: boolean;
  deviceId?: string;
  onChange: (rules: string, mentionIds: string[]) => void;
}) {
  const resources = useHub((hub) => hub.resources);
  const libraryRoot = useHub((hub) => hub.libraryRoot);
  const scan = useHub((hub) => hub.scan);
  const computer = useComputerConnection(deviceId || "");
  const agentId = computer?.snapshot.agents[0]?.id;
  const [catalog, setCatalog] = useState<MentionCandidate[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setCatalog([]);
    setError("");
    const load = deviceId
      ? computerRequest<RemoteComposerCatalog>(deviceId, "composer_catalog", {
          agentId: agentId || "",
          workspaceId: "",
        }).then((catalog) =>
          catalog.mentions
            .filter((entry) => entry.id.startsWith("resource:"))
            .map((entry) => ({ ...entry, kind: entry.kind as MentionCandidate["kind"] })),
        )
      : scan("").then(() => [] as MentionCandidate[]);
    void load.then(
      (entries) => active && setCatalog(entries),
      (reason) => active && setError(errorText(reason)),
    );
    return () => {
      active = false;
    };
  }, [deviceId, agentId, scan]);
  return (
    <div className="inbox-field inbox-supplementary-field">
      <span>{translate("执行电脑规则", "Task rule editor for execution computer.")}</span>
      <ComposerSurface className="inbox-composer inbox-rules-composer">
        <RichEditor
          label={translate("执行电脑规则", "Task rule editor for execution computer.")}
          value={value}
          disabled={disabled}
          submitOnEnter={false}
          onSubmit={() => {}}
          onChange={onChange}
          resources={deviceId ? catalog : resourceMentions(resources, libraryRoot)}
          placeholder={translate(
            "每轮执行的要求，输入 @ 引用共享资源",
            "Requirements for each execution cycle. Input @ to reference shared resources.",
          )}
        />
      </ComposerSurface>
      {error && (
        <p className="inbox-operation-error" role="status">
          {translate("资源加载失败：", "Resource loading failed:")}
          {error}
        </p>
      )}
    </div>
  );
}
