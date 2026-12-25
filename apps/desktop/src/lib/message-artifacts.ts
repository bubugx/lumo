import { deliverySegments } from "./sessions";
import type { Message, Session } from "./types";
export interface MessageArtifact {
  path: string;
  name: string;
  extension: string;
}
export function sameArtifactPath(a: string, b: string, cwd: string) {
  const normalize = (path: string) => {
    const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
    const base = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
    const absolute = /^(?:[a-z]:)?\//i.test(normalized) ? normalized : `${base}/${normalized}`;
    return /^[a-z]:\//i.test(absolute) ? absolute.toLowerCase() : absolute;
  };
  return normalize(a) === normalize(b);
}

const deliverable =
  /\.(md|mdx|markdown|pdf|pptx?|docx?|xlsx?|csv|ods|odt|odp|html?|svg|png|jpe?g|webp|gif|avif|fig|sketch|design|mp4|webm|mov|mp3|wav|m4a|zip)$/i;
export function artifactFiles(paths: Iterable<string>): MessageArtifact[] {
  const files = new Map<string, MessageArtifact>();
  for (const raw of paths) {
    const path = raw.replaceAll("\\", "/");
    if (
      !deliverable.test(path) ||
      path.startsWith("#") ||
      /(^|\/)(node_modules|\.git|\.cache|__pycache__)(\/|$)/.test(path)
    )
      continue;
    if (path.split("/").includes("..") || (/^[a-z]+:/i.test(path) && !/^[a-z]:\//i.test(path)))
      continue;
    const normalized = path.replace(/^\.\//, "");
    files.set(normalized, {
      path: normalized,
      name: normalized.split("/").pop()!,
      extension: normalized.split(".").pop()!.toUpperCase(),
    });
  }
  return [...files.values()];
}

const cache = new WeakMap<Message, MessageArtifact[]>();
export function artifactPath(href: string): string | null {
  if (!href || /^(https?:|mailto:|#|javascript:|data:)/i.test(href)) return null;
  try {
    let path = href;
    if (/^file:/i.test(href)) {
      const url = new URL(href);
      if (url.hostname) return null;
      path = url.pathname.replace(/^\/(?=[a-z]:\/)/i, "");
    }
    if (/^[a-z]+:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
    return decodeURIComponent(path).replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, "");
  } catch {
    return null;
  }
}

export function messageFileLinks(message: Message): string[] {
  if (message.role !== "assistant") return [];
  const paths: string[] = [];
  for (const block of message.blocks) {
    if (block.type !== "text") continue;
    for (const link of block.text.matchAll(
      /(?<!!)\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g,
    )) {
      const path = artifactPath((link[1] || link[2]).trim());
      if (path) paths.push(path);
    }
  }
  return paths;
}

/** A workspace change observed during a run does not establish delivery by that run. */
export function messageArtifacts(message: Message): MessageArtifact[] {
  const cached = cache.get(message);
  if (cached) return cached;
  const result = artifactFiles(messageFileLinks(message));
  cache.set(message, result);
  return result;
}

/** All reply segments for a run share one delivery. Keep explicitly linked
 * files from earlier segments when the final message owns the cards. */
export function runMessageArtifacts(
  message: Message,
  session?: Session,
  cwd = "",
): MessageArtifact[] | undefined {
  const segments = deliverySegments(message, session);
  if (segments?.length && segments.at(-1)?.id !== message.id) return undefined;
  const workspace = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
  const windows = /^[a-z]:\//i.test(workspace);
  const base = windows ? workspace.toLowerCase() : workspace;
  const key = (path: string) => {
    const normalized = path.replace(/(^|\/)\.\//g, "$1");
    const comparable = windows ? normalized.toLowerCase() : normalized;
    return base && comparable.startsWith(base + "/")
      ? comparable.slice(base.length + 1)
      : comparable;
  };
  const files = new Map<string, MessageArtifact>();
  for (const segment of segments?.length ? segments : [message]) {
    for (const file of messageArtifacts(segment)) {
      const identity = key(file.path);
      const absolute = /^(?:[a-z]:)?\//i.test(file.path);
      if (!files.has(identity) || !absolute) files.set(identity, file);
    }
  }
  return [...files.values()];
}
