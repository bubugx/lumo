export type LumoLinkTarget =
  | { kind: "task" | "schedule" | "role"; id?: string }
  | { kind: "session" | "project"; id: string }
  | { kind: "settings"; tab: string; id?: string }
  | { kind: "task-defaults" };

const prefix = "lumo://open/";
const segment = /^(?:[A-Za-z0-9_.~-]|%[0-9a-fA-F]{2})+$/;

function decodeSegment(value: string) {
  if (value.length > 12000 || !segment.test(value)) return;
  try {
    const decoded = decodeURIComponent(value);
    if (!/\p{Cc}/u.test(decoded)) return decoded;
  } catch {
    // Malformed UTF-8 is not an app destination.
  }
}

export function parseLumoLink(href: string): LumoLinkTarget | undefined {
  if (!href.startsWith(prefix)) return;
  const [kind, first, second, extra] = href.slice(prefix.length).split("/", 4);
  if (extra !== undefined) return;
  if (kind === "settings") {
    if (!first || !/^[a-z-]+$/.test(first)) return;
    const id = second === undefined ? undefined : decodeSegment(second);
    if (second === undefined || id) return { kind, tab: first, id };
    return;
  }
  if (second !== undefined) return;
  const id = first === undefined ? undefined : decodeSegment(first);
  if (first !== undefined && !id) return;
  if (kind === "session" || kind === "project") return id ? { kind, id } : undefined;
  if (kind === "task" || kind === "schedule" || kind === "role") return { kind, id };
  if (kind === "task-defaults" && first === undefined) return { kind };
}
