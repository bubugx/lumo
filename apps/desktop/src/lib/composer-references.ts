import type { MentionSource } from "./mention-suggestions";
import { call, desktop, uid } from "./bridge";
import type { Plugin, Session } from "./types";
import type { TextReference } from "./text-references";

export const isPluginReference = (id: string) => id.startsWith("plugin-ref:");

function sources(plugin: Plugin) {
  const declared = plugin.manifest.contributes?.composerReferences;
  if (declared) return declared;
  const permissions = plugin.manifest.permissions;
  if (plugin.id === "lumo.requirements" && permissions.includes("requirements.read"))
    return [{ id: "documents", label: "需求文档" }];
  if (plugin.id === "lumo.figma" && permissions.includes("design.read"))
    return [{ id: "documents", label: "设计稿" }];
  return [];
}

type Result = { itemId: string; name: string; description: string };
export function composerReferenceSources(plugins: Plugin[]): MentionSource[] {
  if (!desktop) return [];
  return plugins
    .filter((p) => p.enabled)
    .flatMap((plugin) =>
      sources(plugin).map((source) => ({
        id: ["plugin-ref", plugin.id, source.id].join(":"),
        label: source.label,
        async search(query, offset, limit) {
          const items = await call<Result[]>("plugin_composer_reference", {
            pluginId: plugin.id,
            sourceId: source.id,
            query,
            offset,
            limit,
          });
          return items.map(({ itemId, name, description }) => ({
            id: ["plugin-ref", plugin.id, source.id, itemId].join(":"),
            name,
            description,
            kind: "plugin-reference",
          }));
        },
      })),
    );
}

export async function resolveComposerReferences(
  ids: string[],
  sessionId: string,
  existing: TextReference[],
) {
  const unresolved = [...new Set(ids.filter(isPluginReference))].filter(
    (id) => !existing.some((reference) => reference.pluginReference?.id === id),
  );
  if (unresolved.length > 8) throw Error("每条消息最多引用 8 项插件内容");
  return Promise.all(
    unresolved.map(async (id) => {
      const [, pluginId, sourceId, itemId] = id.split(":");
      const resolved = await call<{
        title: string;
        text: string;
        grant?: NonNullable<Session["pluginContexts"]>[number];
      }>("plugin_composer_reference", { pluginId, sourceId, itemId });
      return {
        reference: {
          id: uid(),
          sessionId,
          source: resolved.title,
          text: resolved.text,
          pluginReference: { id, title: resolved.title },
        } satisfies TextReference,
        grant: resolved.grant,
      };
    }),
  );
}
