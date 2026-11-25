/** @team is an explicit mode command. Match a standalone mention outside
 * fenced/inline code so emails, identifiers and examples remain literal. */
export const TEAM_MENTION = "team:auto";
export function requestsTeam(text: string, mentions: string[] = []) {
  return (
    mentions.includes(TEAM_MENTION) ||
    /(^|[\s，,：:；;。！？!?])@team(?=$|[\s，,：:；;。！？!?])/iu.test(
      text.replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, ""),
    )
  );
}
