import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import zlib from "node:zlib";
import { historyMessages } from "../lib/history-messages.mjs";
import { historySessions, historyShape } from "../fixtures/history-shape.mjs";

test("inline evidence remains readable without a history database", () => {
  const messages = [{ id: "v1", blocks: [{ type: "text", text: "🦊历史" }] }];
  assert.deepEqual([...historyMessages("", messages)], messages);
  assert.throws(() => [...historyMessages("", [{ _history: [] }])], /Invalid history index/);
  assert.throws(
    () => [...historyMessages("", [{ blocks: [], _history: ["bad"] }])],
    /Ambiguous message storage/,
  );
});

test("paged evidence preserves order and rejects missing, corrupt or invalid pages", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qa-workspace-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = (...ids) => [...historyMessages(root, [{ id: "history", _history: ids }])][0].blocks;
  if (!zlib.zstdDecompressSync) {
    assert.throws(() => read("a".repeat(64)), /22.15/);
    return;
  }
  const db = new DatabaseSync(join(root, "workspace-history.sqlite"));
  try {
    db.exec("CREATE TABLE pages(hash TEXT PRIMARY KEY,body BLOB NOT NULL)");
    const insert = db.prepare("INSERT INTO pages VALUES (?,?)");
    const digest = (text) => createHash("sha256").update(text).digest("hex");
    const pages = [
      [{ type: "tool", text: "工具输出".repeat(4096) }],
      [{ type: "text", text: "结果👩‍💻" }],
    ];
    const [first, second] = pages.map((page) => {
      const bytes = JSON.stringify(page);
      insert.run(digest(bytes), zlib.zstdCompressSync(bytes));
      return digest(bytes);
    });
    assert.deepEqual(read(second, first, second), [...pages[1], ...pages[0], ...pages[1]]);
    assert.throws(() => read(first, "0".repeat(64)), /Missing history page/);
    assert.throws(() => read("wrong"), /Invalid history key/);
    db.prepare("UPDATE pages SET body = ? WHERE hash = ?").run(zlib.zstdCompressSync("[]"), first);
    assert.throws(() => read(first), /History hash mismatch/);
  } finally {
    db.close();
  }
});

test("synthetic fixtures supply stable long tool histories with no local state", () => {
  const shape = historyShape();
  assert.equal(shape.length, 96);
  assert.equal(shape.at(-1).role, "assistant");
  assert.equal(shape.at(-1).blocks.at(-1).type, "text");
  const [first, second] = historySessions(2);
  assert.notEqual(first.id, second.id);
  assert.equal(first.messages.length, 12);
  const [tool] = first.messages[1].blocks;
  assert.equal(tool.type, "tool");
  assert.ok(JSON.parse(tool.text).aggregatedOutput.length >= 4096);
  assert.notEqual(first.messages[1].id, second.messages[1].id);
});
