import type { Root, RootContent } from "hast";
import {
  escapeMentionAttribute,
  readMentionShortcode,
  splitMessageMentions,
} from "@lumo/protocol/message-text";
import { A2A_MENTION } from "./a2a";
import type { Message, Snapshot } from "./types";

export function mentionShortcode(id: string, name: string) {
  return `[@ id="${escapeMentionAttribute(id)}" label="${escapeMentionAttribute(name)}" escaped="true"]`;
}

export function restoreMentionShortcodes(
  text: string,
  ids: string[],
  candidates: { id: string; name: string }[],
) {
  const restored = new Set<string>();
  const byName = new Map<string, string[]>();
  for (const id of ids) {
    const name = candidates.find((item) => item.id === id)?.name;
    if (name) byName.set(name, [...(byName.get(name) || []), id]);
  }
  const names = [...byName.keys()]
    .filter((name) => byName.get(name)?.length === 1)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const shorts = String.raw`\[@ [^\]]+\]`;
  const pattern = names.length
    ? new RegExp(
        `${shorts}|(^|[\\s(（])@(${names.join("|")})(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`,
        "gu",
      )
    : new RegExp(shorts, "g");
  const value = text.replace(
    pattern,
    (match, prefix: string | undefined, name: string | undefined) => {
      if (!name) {
        const { id } = readMentionShortcode(match);
        if (id) restored.add(id);
        return match;
      }
      const [id] = byName.get(name)!;
      restored.add(id);
      return `${prefix ?? ""}${mentionShortcode(id, name)}`;
    },
  );
  return { value, unplaced: ids.filter((id) => !restored.has(id)), ids: [...restored] };
}

export function messageMentionNames(
  message: Pick<Message, "mentionNames" | "mentionIds" | "blocks">,
  catalog: Pick<Snapshot, "agents" | "roles" | "resources" | "plugins">,
): string[] {
  if (message.mentionNames?.length) return message.mentionNames;
  const names = new Set<string>();
  for (const id of message.mentionIds || []) {
    const name =
      catalog.resources.find((resource) => id === `resource:${resource.id}`)?.name ||
      catalog.roles.find((role) => id === role.id)?.name ||
      catalog.plugins.find((plugin) => id === `plugin:${plugin.manifest.id}`)?.manifest.name ||
      (id.startsWith(A2A_MENTION)
        ? catalog.agents.find((agent) => agent.id === id.slice(A2A_MENTION.length))?.name
        : undefined);
    if (name) names.add(name);
    const path = /^(file|directory):(.+)$/.exec(id);
    if (!path) continue;
    const basename = path[2].split(/[\\/]/).filter(Boolean).at(-1);
    if (!basename) continue;
    if (path[1] === "directory") names.add(basename + "/");
    names.add(basename);
  }
  for (const { textReference } of message.blocks) {
    const name =
      textReference?.conversation?.title ||
      textReference?.pluginReference?.title ||
      textReference?.file?.name;
    if (name) names.add(name);
  }
  return [...names];
}

/** Decorate prose only. The stored Markdown and the worker's shared tree stay intact. */
export function highlightMessageMentions(tree: Root, labels: readonly string[] = []): Root {
  const textNodes = (text: string): RootContent[] =>
    splitMessageMentions(text, labels).map((part) =>
      part.mention
        ? {
            type: "element",
            tagName: "span",
            properties: { className: ["message-mention"], title: `内容引用：${part.mention}` },
            children: [{ type: "text", value: part.text }],
          }
        : { type: "text", value: part.text },
    );
  const visit = (node: RootContent): RootContent[] => {
    if (node.type === "text") return textNodes(node.value);
    if (node.type !== "element" || ["a", "code", "pre", "kbd", "samp"].includes(node.tagName))
      return [node];
    return [{ ...node, children: node.children.flatMap(visit) as typeof node.children }];
  };
  return { ...tree, children: tree.children.flatMap(visit) };
}
