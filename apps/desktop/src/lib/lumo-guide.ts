import guide from "../../src-tauri/resources/lumo-guide.json";
import type { MentionCandidate } from "./mention-suggestions";

export const LUMO_MENTION = guide.id;
export const lumoMention: MentionCandidate = {
  id: guide.id,
  name: guide.name,
  kind: guide.kind,
  description: guide.description,
  keywords: guide.keywords,
};

export function lumoGuideInstructions(mentions: readonly string[]) {
  return mentions.includes(LUMO_MENTION) ? guide.instructions : "";
}
