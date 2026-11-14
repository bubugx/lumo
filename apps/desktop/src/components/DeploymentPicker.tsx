import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { Select } from "@lumo/ui/select";
import { message } from "@lumo/ui";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
/** A session chooses a global environment; connection secrets never enter renderer state. */
export function DeploymentPicker({
  sessionId,
  disabled = false,
}: {
  sessionId: string;
  disabled?: boolean;
}) {
  const plugin = useHub((s) =>
    s.plugins.find((p) => p.id === "lumo.deploy" && p.enabled),
  );
  const [environments, setEnvironments] = useState<
      { id: string; name: string }[]
    >([]),
    [selected, setSelected] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!desktop || !plugin) return;
    let active = true;
    const load = async () => {
      try {
        const [catalog, context] = await Promise.all([
          call<{ environments: { id: string; name: string }[] }>(
            "plugin_deploy",
            { pluginId: plugin.id, action: "catalog", args: {}, sessionId },
          ),
          call<{ environment: { id: string } | null }>("plugin_deploy", {
            pluginId: plugin.id,
            action: "context",
            args: {},
            sessionId,
          }),
        ]);
        if (active) {
          setEnvironments(catalog.environments);
          setSelected(context.environment?.id || "");
        }
      } catch {
        if (active) {
          setEnvironments([]);
          setSelected("");
        }
      }
    };
    setSelected("");
    void useHub
      .getState()
      .save()
      .then(load)
      .catch(() => {});
    const timer = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [plugin?.id, sessionId]);
  if (!plugin || !desktop) return null;
  return (
    <div className="deployment-picker">
      <Server size={13} />
      <Select
        label="会话部署环境"
        value={selected}
        disabled={disabled || busy}
        options={[
          { value: "", label: "部署环境" },
          ...environments.map((e) => ({ value: e.id, label: e.name })),
        ]}
        onValueChange={async (environmentId) => {
          setBusy(true);
          try {
            await useHub.getState().save();
            await call("plugin_deploy", {
              pluginId: plugin.id,
              action: "bind",
              args: { environmentId },
              sessionId,
            });
            setSelected(environmentId);
          } catch (e) {
            message(errorText(e), "error");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
