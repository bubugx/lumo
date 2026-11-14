import { jsonRows } from "./parsers.mjs";
const signatures = [
  ["image/png", [137, 80, 78, 71, 13, 10, 26, 10]],
  ["image/jpeg", [255, 216, 255]],
  ["image/gif", [71, 73, 70, 56]],
];
function image(source) {
  if (
    source?.type !== "base64" ||
    typeof source.data !== "string" ||
    source.data.length > 14 * 1024 * 1024
  )
    return null;
  try {
    const head = Uint8Array.from(atob(source.data.slice(0, 16)), (c) =>
      c.charCodeAt(0),
    );
    const type =
      signatures.find(([, magic]) =>
        magic.every((b, i) => head[i] === b),
      )?.[0] ||
      (head[0] === 82 &&
      head[1] === 73 &&
      head[2] === 70 &&
      head[8] === 87 &&
      head[9] === 69 &&
      head[10] === 66 &&
      head[11] === 80
        ? "image/webp"
        : null);
    return type === source.media_type
      ? { mediaType: type, base64: source.data }
      : null;
  } catch {
    return null;
  }
}
/** Raw image/hook details are retained only for explicitly selected tool history
 * and are never copied to exported map documents or plugin persistent storage. */
export function historyDetails(rows) {
  let turn = 0;
  const images = [],
    hooks = new Map();
  for (const row of rows) {
    const message = row.message || row;
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (
      (message.role === "user" || row.type === "user") &&
      blocks.some((b) => b.type !== "tool_result")
    ) {
      turn++;
      const pictures = blocks.filter((b) => b.type === "image");
      if (pictures.length)
        images.push({
          turn,
          images: pictures.map((b, i) => ({
            i,
            pasteId: null,
            mediaType: b.source?.media_type || "",
            available: !!image(b.source),
            _data: image(b.source),
          })),
        });
    }
    const a = row.attachment;
    if (
      a &&
      ["hook_blocking_error", "hook_non_blocking_error"].includes(a.type) &&
      row.uuid
    ) {
      const be = a.blockingError;
      hooks.set(row.uuid, {
        message:
          String(be?.blockingError || a.stderr || a.stdout || "").slice(
            0,
            4000,
          ) || null,
        command: String(be?.command || a.command || "").slice(0, 4000) || null,
      });
    }
  }
  return { images, hooks };
}
