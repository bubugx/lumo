// Isolated, repeatable storage probe; never opens an installed user's database.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { database } from "../apps/server/src/database.ts";

if (!isMainThread) {
  const db = database(workerData.path);
  const insert = db.prepare("INSERT INTO audit(actor,action,target,created) VALUES(?,?,?,?)");
  parentPort.postMessage({ ready: true });
  Atomics.wait(new Int32Array(workerData.gate), 0, 0);
  let errors = 0;
  for (let i = 0; i < 100; i++) {
    try {
      insert.run(`worker-${workerData.id}`, "probe", String(i), i);
    } catch (error) {
      if (!/locked|busy/i.test(error.message)) throw error;
      errors++;
    }
  }
  db.close();
  parentPort.postMessage({ errors });
} else {
  const root = await mkdtemp(join(tmpdir(), "lumo-storage-probe-"));
  const path = join(root, "server.sqlite");
  const db = database(path);
  try {
    const size = 100000;
    db.prepare(
      "INSERT INTO users VALUES('owner','probe@local','probe','unused','publisher',1)",
    ).run();
    const session = db.prepare("INSERT INTO sessions VALUES(?,'owner',?)");
    const receipt = db.prepare("INSERT INTO telemetry_receipts VALUES(?,?)");
    const audit = db.prepare(
      "INSERT INTO audit(actor,action,target,created) VALUES('owner','seed',?,?)",
    );
    db.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < size; i++) {
      session.run(String(i), i + 1);
      receipt.run(String(i), i + 1);
      audit.run(String(i), i + 1);
    }
    db.exec("COMMIT");
    const cleanupSql = [
      "DELETE FROM sessions WHERE expires<?",
      "DELETE FROM telemetry_receipts WHERE created<?",
      "DELETE FROM audit WHERE created<?",
    ];
    const plan = cleanupSql.map((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(0));
    const cleanup = cleanupSql.map((sql) => db.prepare(sql));
    const samples = [];
    for (let i = 0; i < 31; i++) {
      const start = performance.now();
      for (const statement of cleanup) assert.equal(statement.run(0).changes, 0);
      samples.push(performance.now() - start);
    }
    const gate = new SharedArrayBuffer(4);
    const workers = Array.from({ length: 4 }, (_, id) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { path, id, gate } });
      const ready = new Promise((resolve, reject) => {
        worker.once("error", reject);
        worker.once("message", resolve);
      });
      const done = new Promise((resolve, reject) => {
        worker.on("error", reject);
        worker.on("message", (message) => {
          if ("errors" in message) resolve(message.errors);
        });
      });
      return { worker, ready, done };
    });
    await Promise.all(workers.map(({ ready }) => ready));
    const start = performance.now();
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0);
    const errors = (await Promise.all(workers.map(({ done }) => done))).reduce((a, b) => a + b, 0);
    const concurrentMs = performance.now() - start;
    for (const { worker } of workers) await worker.terminate();
    const stored = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='probe'").get().n;
    assert.equal(stored + errors, 400);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    samples.sort((a, b) => a - b);
    console.log(
      JSON.stringify(
        {
          phase: process.argv[2] || "probe",
          at: new Date().toISOString(),
          environment: {
            node: process.version,
            sqlite: db.prepare("SELECT sqlite_version() AS v").get().v,
            platform: platform(),
            release: release(),
            cpu: cpus()[0].model,
          },
          rowsPerTable: size,
          cleanup: { medianMs: samples[15], p95Ms: samples[29], samples: samples.length, plan },
          concurrent: {
            workers: 4,
            attempts: 400,
            stored,
            busyErrors: errors,
            elapsedMs: concurrentMs,
          },
          integrity: "ok",
          foreignKeys: "ok",
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
}
