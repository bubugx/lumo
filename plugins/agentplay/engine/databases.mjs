const decoder = new TextDecoder();
const bytes = (v) =>
  v?.base64
    ? Uint8Array.from(atob(v.base64), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(String(v || ""));
const text = (v) => decoder.decode(bytes(v));
const json = (v) => {
  try {
    return JSON.parse(typeof v === "string" ? v : text(v));
  } catch {
    return {};
  }
};
const hex = (b) =>
  Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
/** Minimal bounded protobuf reader for Cursor's root manifest. Unknown fields
 * are skipped according to the wire type; truncated data never loops. */
export function protobuf(data) {
  let at = 0;
  const out = [];
  const varint = () => {
    let n = 0,
      shift = 0;
    for (let i = 0; i < 8; i++) {
      if (at >= data.length) throw Error("数据库记录不完整");
      const byte = data[at++];
      n += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) return n;
      shift += 7;
    }
    throw Error("数据库整数超出范围");
  };
  try {
    while (at < data.length) {
      const tag = varint(),
        field = Math.floor(tag / 8),
        wire = tag % 8;
      let value;
      if (wire === 0) value = varint();
      else if ([1, 2, 5].includes(wire)) {
        const length = wire === 1 ? 8 : wire === 5 ? 4 : varint();
        if (at + length > data.length) break;
        value = data.slice(at, at + length);
        at += length;
      } else break;
      out.push({ field, wire, value });
    }
  } catch {}
  return out;
}
export async function decodeDatabase(invoke, root, path, agent) {
  const table = async (name) => {
    const rows = [];
    let offset = 0;
    for (let i = 0; i < 100; i++) {
      const p = await invoke("execution.history.table", {
        root,
        path,
        table: name,
        offset,
      });
      rows.push(...p.rows);
      if (p.done || p.nextOffset <= offset) break;
      offset = p.nextOffset;
    }
    return rows;
  };
  if (agent === "opencode") {
    const sessions = await table("session"),
      messages = await table("message"),
      parts = await table("part");
    return sessions.map((s) => ({
      id: s.id,
      title: s.title,
      cwd: s.directory,
      records: messages
        .filter((m) => m.session_id === s.id)
        .sort((a, b) => a.time_created - b.time_created)
        .map((m) => ({
          id: m.id,
          sessionID: s.id,
          message: { ...json(m.data), path: { cwd: s.directory } },
          parts: parts
            .filter((p) => p.message_id === m.id)
            .sort((a, b) => a.time_created - b.time_created)
            .map((p) => json(p.data)),
        })),
    }));
  }
  if (path.endsWith("store.db")) {
    const metaRows = await table("meta"),
      blobs = await table("blobs");
    const raw = metaRows.find((r) => r.key === "0")?.value;
    let meta;
    try {
      meta = JSON.parse(
        decoder.decode(
          Uint8Array.from(text(raw).match(/../g) || [], (v) => parseInt(v, 16)),
        ),
      );
    } catch {
      return [];
    }
    const byId = new Map(blobs.map((b) => [b.id, b.data])),
      root = byId.get(meta.latestRootBlobId);
    if (!root) return [];
    const fields = protobuf(bytes(root)),
      ids = fields
        .filter((f) => f.field === 1 && f.wire === 2)
        .map((f) => hex(f.value));
    const uri = fields.find((f) => f.field === 9 && f.wire === 2);
    let cwd = "";
    try {
      cwd = decodeURIComponent(new URL(decoder.decode(uri.value)).pathname);
    } catch {}
    return [
      {
        id: meta.agentId || path,
        title: meta.name,
        cwd,
        records: [
          { type: "cursor_store_session", ...meta, cwd },
          ...ids.map((id) => json(byId.get(id))).filter((m) => m.role),
        ],
      },
    ];
  }
  if (path.endsWith("state.vscdb")) {
    const all = await table("cursorDiskKV"),
      lookup = new Map(all.map((r) => [r.key, json(r.value)]));
    return all
      .filter((r) => r.key.startsWith("composerData:"))
      .map((r) => {
        const c = json(r.value),
          id = c.composerId || r.key.slice(13);
        const bubbles = all
          .filter((r) => r.key.startsWith("bubbleId:" + id + ":"))
          .map((r) => json(r.value))
          .sort((a, b) =>
            String(a.createdAt || "").localeCompare(b.createdAt || ""),
          );
        return {
          id,
          title: c.name,
          cwd: c.gitWorktree?.worktreePath || c.trackedGitRepos?.[0]?.repoPath,
          records: bubbles.map((b) => ({
            role: b.type === 1 ? "user" : "assistant",
            createdAt: b.createdAt,
            id: b.bubbleId,
            content: [
              ...(b.text ? [{ type: "text", text: b.text }] : []),
              ...(b.toolFormerData
                ? [
                    {
                      type: "tool-call",
                      name: b.toolFormerData.name || b.toolFormerData.toolName,
                      id: b.toolFormerData.toolCallId,
                      input:
                        b.toolFormerData.params || b.toolFormerData.rawArgs,
                      status: b.toolFormerData.status,
                    },
                  ]
                : []),
            ],
          })),
        };
      });
  }
  return [];
}
