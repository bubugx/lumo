import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { cpus, platform, arch } from "node:os";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { transform } from "esbuild";

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
};
const count = Number(option("--sessions", 500));
const iterations = Number(option("--iterations", 200));
const repeats = Number(option("--repeats", 7));
const baselineRef = option("--baseline-ref", "HEAD");
const output = option("--output");
assert(Number.isSafeInteger(count) && count > 0 && count <= 10000, "invalid session count");
assert(Number.isSafeInteger(iterations) && iterations > 0, "invalid iteration count");
assert(Number.isSafeInteger(repeats) && repeats >= 3, "at least three samples required");
const runFile = promisify(execFile);
const sourcePath = "packages/protocol/message-history.ts";
const { stdout: baselineCommit } = await runFile("git", ["rev-parse", baselineRef]);
const { stdout: beforeSource } = await runFile("git", [
  "show",
  `${baselineCommit.trim()}:${sourcePath}`,
]);
const afterSource = await readFile(sourcePath, "utf8");
const load = async (source) => {
  const { code } = await transform(source, { loader: "ts", format: "esm" });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
};
const before = await load(beforeSource);
const after = await load(afterSource);
const sessions = Array.from({ length: count }, (_, index) => ({
  id: `session-${index}`,
  name: `Session ${index}`,
  mode: "single",
  status: "completed",
  agentId: "codex",
  workspaceId: "",
  created: index,
  messageView: "full",
  detailVersion: "host:2",
  messageTotal: 5,
  messages: Array.from({ length: 5 }, (_, message) => ({
    id: `session-${index}-message-${message}`,
    role: "assistant",
    name: "Agent",
    status: "completed",
    time: message,
    text: `Session ${index}, message ${message}`,
    blocks: [{ id: `block-${message}`, type: "text", text: `Message ${message}` }],
  })),
}));
const previous = {
  sessions,
  selectedSessionId: "session-0",
  agents: [],
  workspaces: [],
  updated: 1,
};
const incoming = {
  ...previous,
  updated: 2,
  sessions: sessions
    .slice()
    .reverse()
    .map((session, index) => ({
      ...session,
      messageView: "preview",
      detailVersion: index % 7 === 0 ? "host:1" : index % 7 === 1 ? "host:3" : "host:2",
      messages: session.messages.slice(-1),
    })),
};
const input = JSON.stringify({ previous, incoming });
const oldCache = new before.HistoryCache();
const newCache = new after.HistoryCache();
const operations = {
  merge: {
    before: () => before.mergeHistory(previous, incoming),
    after: () => after.mergeHistory(previous, incoming),
  },
  boundedCache: {
    before: () => oldCache.merge(previous, incoming),
    after: () => newCache.merge(previous, incoming),
  },
};
const scenarios = {};
for (const [name, operationsForScenario] of Object.entries(operations)) {
  assert.deepEqual(operationsForScenario.after(), operationsForScenario.before());
  const samples = { before: [], after: [] };
  for (let sample = 0; sample < repeats + 2; sample++) {
    const order = sample % 2 ? ["after", "before"] : ["before", "after"];
    for (const variant of order) {
      const start = performance.now();
      let result;
      for (let index = 0; index < iterations; index++) result = operationsForScenario[variant]();
      const elapsed = performance.now() - start;
      assert.equal(result.sessions.length, count);
      if (sample >= 2) samples[variant].push(elapsed / iterations);
    }
  }
  assert.deepEqual(operationsForScenario.after(), operationsForScenario.before());
  const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const beforeMs = median(samples.before);
  const afterMs = median(samples.after);
  scenarios[name] = {
    operationsPerSample: iterations,
    sessionsPerOperation: count,
    samplesMsPerOperation: samples,
    medianMsPerOperation: { before: beforeMs, after: afterMs },
    speedup: beforeMs / afterMs,
    reductionPercent: (1 - afterMs / beforeMs) * 100,
  };
}
assert.equal(JSON.stringify({ previous, incoming }), input, "history operations mutated input");
assert.equal(
  await readFile(sourcePath, "utf8"),
  afterSource,
  "history source changed during benchmark",
);
const result = {
  passed: true,
  baselineCommit: baselineCommit.trim(),
  sourcePath,
  sourceSha256: {
    before: createHash("sha256").update(beforeSource).digest("hex"),
    after: createHash("sha256").update(afterSource).digest("hex"),
  },
  sourceUnchangedDuringBenchmark: true,
  environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
  sessions: count,
  iterations,
  repeats,
  warmups: 2,
  scenarios,
  scope:
    "Real production history functions; reversed catalogs and partial, unchanged and stale previews. No network, encryption or UI rendering.",
};
if (output) {
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(resolve(output), JSON.stringify(result, null, 2) + "\n");
}
console.log(JSON.stringify(result, null, 2));
