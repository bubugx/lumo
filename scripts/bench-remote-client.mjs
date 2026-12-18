import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { cpus, platform, arch } from "node:os";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { build } from "esbuild";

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
const sourcePath = "apps/desktop/src/lib/computer-session-index.ts";
const { stdout: baselineCommit } = await runFile("git", ["rev-parse", baselineRef]);
const { stdout: beforeSource } = await runFile("git", [
  "show",
  `${baselineCommit.trim()}:${sourcePath}`,
]);
const afterSource = await readFile(sourcePath, "utf8");

// Each variant and scenario gets its own process to keep V8 feedback independent.
function measure(index, count, iterations, repeats, selectedScenario) {
  const sessions = Array.from({ length: count }, (_, position) => ({
    id: `session-${position}`,
    name: `Session ${position}`,
    workspaceId: "workspace",
    agentId: "codex",
    mode: "single",
    status: position === 0 ? "thinking" : "idle",
    created: position,
    messages: [
      {
        id: `message-${position}`,
        role: position === 0 ? "assistant" : "user",
        status: position === 0 ? "thinking" : "completed",
        runId: position === 0 ? "run-1" : undefined,
        time: position,
        blocks: [{ id: `block-${position}`, type: "text", text: "streaming output" }],
      },
    ],
  }));
  const input = JSON.stringify(sessions);
  const streaming = (iteration) => {
    const next = sessions.slice();
    const session = sessions[0];
    const message = session.messages[0];
    next[0] = {
      ...session,
      messages: [
        { ...message, blocks: [{ ...message.blocks[0], text: `stream revision ${iteration}` }] },
      ],
    };
    return next;
  };
  const cases = {
    unchangedList: {
      description: "One index query with the same immutable sessions array.",
      run: () => index(sessions, 0, 1),
    },
    streamedUpdate: {
      description:
        "One query after a fresh immutable array/session/message/block for each streamed update; cache miss every time.",
      run: (iteration) => index(streaming(iteration), 0, 1),
    },
    pagedCatalog: {
      description:
        "Read the entire catalog in pages of 100, sharing one newly created array across its pages; the first page is always a cache miss.",
      run: () => {
        const array = sessions.slice();
        const pages = [];
        for (let offset = 0; offset < count; offset += 100) pages.push(index(array, offset, 100));
        return pages;
      },
    },
  };
  const scenarios = {};
  for (const [name, scenario] of Object.entries(cases)) {
    if (name !== selectedScenario) continue;
    const samples = [];
    const queriesPerOperation = name === "pagedCatalog" ? Math.ceil(count / 100) : 1;
    const warmupOperations = Math.max(iterations, Math.ceil(500 / queriesPerOperation));
    let last;
    for (let sample = 0; sample < repeats + 2; sample++) {
      const operations = sample < 2 ? warmupOperations : iterations;
      const start = performance.now();
      for (let iteration = 0; iteration < operations; iteration++) last = scenario.run(iteration);
      const elapsed = performance.now() - start;
      if (sample >= 2) samples.push(elapsed / iterations);
    }
    const pages = Array.isArray(last) ? last : [last];
    assert(pages.every((page) => page.total === count));
    if (name === "pagedCatalog")
      assert.deepEqual(
        pages.flatMap((page) => page.items.map((item) => item.id)),
        sessions.map((session) => session.id),
      );
    else assert.equal(last.items[0].id, "session-0");
    scenarios[name] = {
      description: scenario.description,
      operationsPerSample: iterations,
      indexQueriesPerSample: iterations * queriesPerOperation,
      warmupOperationsPerRound: warmupOperations,
      warmupIndexQueriesPerRound: warmupOperations * queriesPerOperation,
      samples,
      resultSha256: createHash("sha256").update(JSON.stringify(last)).digest("hex"),
    };
  }
  const original = index(sessions);
  const changed = sessions.map((session, position) =>
    position === 0 ? { ...session, name: "Renamed" } : session,
  );
  const renamed = index(changed);
  assert.notEqual(renamed.version, original.version);
  assert.equal(renamed.items[0].name, "Renamed");
  assert.equal(index(sessions).version, original.version);
  assert.equal(JSON.stringify(sessions), input, "index operations mutated input");
  return scenarios;
}
const measurements = {};
for (const [variant, source] of [
  ["before", beforeSource],
  ["after", afterSource],
]) {
  const bundled = await build({
    stdin: { contents: source, resolveDir: dirname(resolve(sourcePath)), loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const uri = `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`;
  measurements[variant] = {};
  for (const scenario of ["unchangedList", "streamedUpdate", "pagedCatalog"]) {
    const worker = `import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const { computerSessionIndex } = await import(${JSON.stringify(uri)});
const measure = ${measure.toString()};
console.log(JSON.stringify(measure(computerSessionIndex, ${count}, ${iterations}, ${repeats}, ${JSON.stringify(scenario)})));`;
    // execFile passes code as an argv value; it never goes through a shell.
    const { stdout } = await runFile(process.execPath, ["--input-type=module", "-e", worker]);
    Object.assign(measurements[variant], JSON.parse(stdout));
  }
}
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const scenarios = {};
for (const [name, before] of Object.entries(measurements.before)) {
  const after = measurements.after[name];
  assert.equal(before.resultSha256, after.resultSha256, `${name} changed the index result`);
  const beforeMs = median(before.samples);
  const afterMs = median(after.samples);
  scenarios[name] = {
    description: before.description,
    operationsPerSample: before.operationsPerSample,
    indexQueriesPerSample: before.indexQueriesPerSample,
    warmupOperationsPerRound: before.warmupOperationsPerRound,
    warmupIndexQueriesPerRound: before.warmupIndexQueriesPerRound,
    samplesMsPerOperation: { before: before.samples, after: after.samples },
    medianMsPerOperation: { before: beforeMs, after: afterMs },
    speedup: beforeMs / afterMs,
    reductionPercent: (1 - afterMs / beforeMs) * 100,
    resultSha256: after.resultSha256,
  };
}
assert.equal(
  await readFile(sourcePath, "utf8"),
  afterSource,
  "index source changed during benchmark",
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
  isolation:
    "Each variant and scenario is measured in a separate Node process to keep V8 feedback independent.",
  scenarios,
  scope:
    "Real baseline index source versus current index, with the same production session helpers; scheduling, network, encryption and rendering are excluded.",
};
if (output) {
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(resolve(output), JSON.stringify(result, null, 2) + "\n");
}
console.log(JSON.stringify(result, null, 2));
