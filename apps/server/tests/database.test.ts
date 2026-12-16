import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { database } from "../src/database.ts";

test("simultaneous first opens serialize schema migrations and preserve every writer", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-database-startup-"));
  try {
    for (let round = 0; round < 4; round++) {
      const path = join(root, `startup-${round}.sqlite`);
      const gate = new SharedArrayBuffer(4);
      const workers = Array.from({ length: 8 }, (_, id) => {
        const worker = new Worker(new URL("./fixtures/database-startup.mjs", import.meta.url), {
          workerData: { path, gate, id },
        });
        const ready = new Promise((resolve, reject) => {
          worker.once("message", resolve);
          worker.once("error", reject);
        });
        const done = new Promise((resolve, reject) => {
          worker.on("message", (message) => {
            if (message === "done") resolve(message);
          });
          worker.once("error", reject);
        });
        return { worker, ready, done };
      });
      try {
        await Promise.all(workers.map(({ ready }) => ready));
        Atomics.store(new Int32Array(gate), 0, 1);
        Atomics.notify(new Int32Array(gate), 0);
        await Promise.all(workers.map(({ done }) => done));
        const db = database(path);
        try {
          assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit").get()!.n, 8);
        } finally {
          db.close();
        }
      } finally {
        await Promise.all(workers.map(({ worker }) => worker.terminate()));
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("existing databases gain cleanup indexes and wait for an independent writer without losing commits", async () => {
  const root = await mkdtemp(join(tmpdir(), "lumo-database-lock-"));
  const path = join(root, "server.sqlite");
  let db = database(path);
  let worker;
  try {
    db.exec(
      "DROP INDEX sessions_expires; DROP INDEX telemetry_receipts_created; DROP INDEX audit_created",
    );
    db.close();
    db = database(path);
    for (const [table, column] of [
      ["sessions", "expires"],
      ["telemetry_receipts", "created"],
      ["audit", "created"],
    ]) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN DELETE FROM ${table} WHERE ${column}<?`).all(1);
      assert.ok(
        plan.some((row) => /USING (?:COVERING )?INDEX/.test(String(row.detail))),
        JSON.stringify(plan),
      );
    }
    worker = new Worker(new URL("./fixtures/database-lock.mjs", import.meta.url), {
      workerData: path,
    });
    await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    assert.equal(
      db
        .prepare("INSERT INTO audit(actor,action,target,created) VALUES('main','test','main',1)")
        .run().changes,
      1,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit").get()!.n, 2);
    assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    if (worker) await worker.terminate();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
