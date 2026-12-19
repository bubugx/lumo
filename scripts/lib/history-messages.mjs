// Stream only the requested evidence. Never copy or open a live database for writing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";

export function* historyMessages(root, messages) {
  let db, query;
  try {
    for (const message of messages) {
      if (!Object.hasOwn(message, "_history")) {
        yield message;
        continue;
      }
      assert(Array.isArray(message._history) && message._history.length, "Invalid history index");
      assert(!Object.hasOwn(message, "blocks"), "Ambiguous message storage");
      if (!db) {
        assert(zlib.zstdDecompressSync, "Reading paged history requires Node 22.15 or later");
        db = new DatabaseSync(join(root, "workspace-history.sqlite"), { readOnly: true });
        query = db.prepare("SELECT body FROM pages WHERE hash = ?");
      }
      const blocks = message._history.flatMap((hash) => {
        assert(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash), "Invalid history key");
        const page = query.get(hash);
        assert(page, "Missing history page");
        const raw = zlib.zstdDecompressSync(page.body);
        assert.equal(createHash("sha256").update(raw).digest("hex"), hash, "History hash mismatch");
        const contents = JSON.parse(raw.toString("utf8"));
        assert(Array.isArray(contents), "Invalid block page");
        return contents;
      });
      yield { ...message, blocks };
    }
  } finally {
    db?.close();
  }
}
