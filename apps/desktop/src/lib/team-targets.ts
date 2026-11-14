import type { Role } from "./types";
/** Prefer editor identities; pasted/plain-text mentions remain addressable. */
export function teamTargets(
  roles: Pick<Role, "id" | "name">[],
  mentions: string[],
  text: string,
) {
  const explicit = roles
    .filter((role) => mentions.includes(role.id))
    .map((role) => role.id);
  if (explicit.length) return explicit;
  return roles
    .filter((role) => {
      const token = "@" + role.name;
      let at = text.indexOf(token);
      while (at >= 0) {
        const end = at + token.length;
        if (
          (at === 0 || /[\s，,：:；;。！？!?]/u.test(text[at - 1])) &&
          (end === text.length || /[\s，,：:；;。！？!?]/u.test(text[end]))
        )
          return true;
        at = text.indexOf(token, at + 1);
      }
      return false;
    })
    .map((role) => role.id);
}
