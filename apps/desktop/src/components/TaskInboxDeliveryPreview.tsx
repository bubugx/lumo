import { Button, Empty } from "@lumo/ui";
import { useEffect } from "react";
import { Layers } from "lucide-react";
import { useHub } from "../lib/store";
import { registerTaskArtifactPreview, useTaskDeliveryPreview } from "../lib/task-artifact-preview";
import { Modal } from "./Modal";
import { PluginHost } from "./PluginHost";

export function TaskInboxDeliveryPreview({
  sessionId,
  resourceSessionIds = [],
}: {
  sessionId?: string;
  resourceSessionIds?: string[];
}) {
  const request = useTaskDeliveryPreview((state) => state.request);
  const sourceKey = [...new Set(resourceSessionIds)].sort().join("\n");
  useEffect(() => {
    const cleanups = sourceKey ? sourceKey.split("\n").map(registerTaskArtifactPreview) : [];
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [sourceKey]);
  const selected =
    request && (request.sessionId === sessionId || resourceSessionIds.includes(request.sessionId))
      ? request
      : undefined;
  const plugin = useHub((state) =>
    selected
      ? state.plugins.find((entry) => entry.id === selected.resource.pluginId && entry.enabled)
      : undefined,
  );
  if (!selected) return null;
  const close = () => useTaskDeliveryPreview.setState({ request: undefined });
  return (
    <Modal
      title={selected.resource.title || "任务成果"}
      className="task-inbox-delivery-modal"
      onClose={close}
    >
      {plugin ? (
        <div className="task-inbox-delivery-host">
          <PluginHost
            key={`${plugin.id}:${selected.sessionId}`}
            plugin={plugin}
            sessionId={selected.sessionId}
          />
        </div>
      ) : (
        <Empty
          size="compact"
          image={<Layers />}
          title="成果插件不可用"
          description="请检查对应插件是否已启用，任务审核记录仍然保留。"
        />
      )}
      <div className="modal-actions">
        <Button className="secondary" onClick={close}>
          返回任务
        </Button>
      </div>
    </Modal>
  );
}
