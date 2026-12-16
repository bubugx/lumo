// Scripted planner fixture: all desktop operations use the production MCP gateway.
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
if (process.argv.includes("--version")) {
  console.log("Skydive QA 1.0.0");
  process.exit(0);
}
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const reply = (r, result) => send({ id: r.id, result });
const notify = (method, params) => send({ method, params });
let config;
async function verify() {
  const source = config.mcp_servers.lumo_tools;
  assert(source, "missing production gateway");
  const child = spawn(source.command, source.args, {
    env: { ...process.env, ...source.env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let sequence = 0;
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    const response = JSON.parse(line);
    pending.get(response.id)?.(response.result);
    pending.delete(response.id);
  });
  const rpc = (name, args = {}, reuseId) =>
    new Promise((resolve, reject) => {
      const id = reuseId ?? ++sequence;
      const timer = setTimeout(() => reject(Error("MCP timeout: " + name)), 30000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }) + "\n",
      );
    });
  let calls = 0,
    bytes = 0;
  const callRaw = (tool, args = {}) =>
    rpc("tools_call", { module: "computer", tool, arguments: args });
  const call = async (tool, args = {}) => {
    calls++;
    const result = await callRaw(tool, args);
    bytes += JSON.stringify(result).length;
    assert(!result.isError, JSON.stringify(result));
    return JSON.parse(result.content[0].text);
  };
  const root = process.env.SKYDIVE_QA_STATE;
  const toggle = async (enabled) => {
    const data = JSON.parse(await readFile(root + "/workspace.json", "utf8"));
    const plugin = data.plugins.find((p) => p.id === "lumo.skydive");
    assert(plugin);
    plugin.enabled = enabled;
    await writeFile(root + "/workspace.json", JSON.stringify(data));
  };
  const bundle = "studio.lumo.qa.skydive-fixture";
  const snap = () => call("computer_snapshot", { bundleId: bundle });
  const field = (s, label) => {
    const n = s.nodes.find((n) => n.role === "AXTextField" && n.description === label);
    assert(n, label);
    return n;
  };
  const button = (s) => {
    const n = s.nodes.find((n) => n.role === "AXButton" && n.name === "Search");
    assert(n, "Search button");
    return n;
  };
  const report = {
    passed: false,
    checks: [],
    runs: [],
    environment: {
      platform: process.platform,
      arch: process.arch,
      measuredAt: new Date().toISOString(),
      model: "scripted planner; no inference latency included",
    },
  };
  try {
    const loaded = await rpc("tools_load", { module: "computer" });
    assert(!loaded.isError, JSON.stringify(loaded));
    await toggle(true);
    let apps;
    for (let attempt = 0; attempt < 50; attempt++) {
      apps = await call("computer_apps");
      if (apps.apps.some((a) => a.bundleId === bundle)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(apps.backend, "skydive");
    assert(
      apps.apps.some((a) => a.bundleId === bundle),
      "fixture did not register with NSWorkspace",
    );
    const legacyOverride = await call("computer_apps", { backend: "computer-use" });
    assert.equal(legacyOverride.backend, "computer-use");
    assert.equal((await call("computer_apps")).backend, "skydive");
    report.checks.push("Explicit Computer Use fallback works while plugin remains enabled");
    const initial = await snap();
    assert(!JSON.stringify(initial).includes("DO_NOT_READ_SKYDIVE_SECRET"));
    assert(!initial.nodes.some((n) => n.subrole === "AXSecureTextField"));
    report.checks.push(
      "Installed plugin selects Skydive through the real gateway; secure subtree omitted",
    );
    // Malformed later step must be rejected before the earlier step mutates anything.
    const malformed = await callRaw("computer_batch", {
      steps: [
        { action: "fill", id: field(initial, "Search query").id, text: "MUST_NOT_WRITE" },
        { action: "fill" },
      ],
    });
    assert(malformed.isError);
    const afterMalformed = await snap();
    assert.notEqual(field(afterMalformed, "Search query").value, "MUST_NOT_WRITE");
    report.checks.push("Batch validates all step schemas before mutation");
    // An execution-time failure exposes partial completion and never executes later steps.
    const partial = await call("computer_batch", {
      steps: [
        { action: "fill", id: field(afterMalformed, "Search query").id, text: "PARTIAL_OK" },
        { action: "click", id: "missing:0" },
        { action: "fill", id: field(afterMalformed, "Note").id, text: "MUST_NOT_RUN" },
      ],
      snapshotBundleId: bundle,
    });
    assert.equal(partial.ok, false);
    assert.equal(partial.completed.length, 1);
    assert.equal(partial.failedIndex, 1);
    assert.equal(field(partial.observation, "Search query").value, "PARTIAL_OK");
    assert.notEqual(field(partial.observation, "Note").value, "MUST_NOT_RUN");
    const stale = await callRaw("computer_fill", {
      id: field(afterMalformed, "Search query").id,
      text: "STALE",
    });
    assert(stale.isError);
    report.checks.push(
      "Runtime failure stops the batch with exact partial results; old node IDs expire",
    );
    // Put another app in front and verify background writes preserve that focus.
    await call("computer_activate", { bundleId: "com.apple.finder" });
    const foreground = await call("computer_apps");
    const front = foreground.frontmostBundleId;
    report.environment.frontmostBundleId = front;
    let before = await snap();
    const background = await call("computer_batch", {
      steps: [
        { action: "fill", id: field(before, "Search query").id, text: "后台中文" },
        { action: "fill", id: field(before, "Note").id, text: "note" },
        { action: "click", id: button(before).id },
      ],
      snapshotBundleId: bundle,
    });
    assert(background.ok);
    assert.equal((await call("computer_apps")).frontmostBundleId, front);
    report.checks.push(
      "Real Chinese fill and button press work in background and preserve frontmost app",
    );
    // Mutation between steps must stop a stale target, never retarget it by index.
    const namedButton = (s, name) => {
      const node = s.nodes.find((n) => n.role === "AXButton" && n.name === name);
      assert(node, name);
      return node;
    };
    before = await snap();
    const changed = await call("computer_batch", {
      steps: [
        { action: "click", id: namedButton(before, "Change target").id },
        { action: "fill", id: field(before, "Search query").id, text: "WRONG_TARGET" },
      ],
      snapshotBundleId: bundle,
    });
    assert.equal(changed.failedIndex, 1);
    assert.equal(changed.completed.length, 1);
    assert.notEqual(field(changed.observation, "Changed query").value, "WRONG_TARGET");
    await call("computer_click", { id: namedButton(changed.observation, "Change target").id });
    before = await snap();
    const disabled = await call("computer_batch", {
      steps: [
        { action: "click", id: namedButton(before, "Toggle note").id },
        { action: "fill", id: field(before, "Note").id, text: "DISABLED_WRITE" },
      ],
      snapshotBundleId: bundle,
    });
    assert.equal(disabled.failedIndex, 1);
    assert.equal(disabled.completed.length, 1);
    assert.notEqual(field(disabled.observation, "Note").value, "DISABLED_WRITE");
    await call("computer_click", { id: namedButton(disabled.observation, "Toggle note").id });
    report.checks.push("Changed and disabled targets are rejected after an earlier batch step");
    // The same request ID must return the durable receipt without pressing again.
    before = await snap();
    const duplicateArgs = {
      steps: [{ action: "click", id: button(before).id }],
      snapshotBundleId: bundle,
    };
    const firstReceipt = await callRaw("computer_batch", duplicateArgs);
    const deliveredId = sequence;
    assert(!firstReceipt.isError);
    const firstCount = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8")).count;
    const replay = await rpc(
      "tools_call",
      { module: "computer", tool: "computer_batch", arguments: duplicateArgs },
      deliveredId,
    );
    assert.deepEqual(replay, firstReceipt);
    assert.equal(
      JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8")).count,
      firstCount,
    );
    report.checks.push(
      "Duplicate delivery returns the receipt and does not repeat the button action",
    );
    // Repeated alternating workflows, each with independently verified native app output.
    for (let round = 0; round < 12; round++) {
      for (const strategy of round % 2
        ? ["skydive", "skydive-single", "computer-use"]
        : ["computer-use", "skydive-single", "skydive"]) {
        const fast = strategy !== "computer-use";
        await toggle(fast);
        calls = 0;
        bytes = 0;
        const text = `测量-${round}-${fast ? "skydive" : "legacy"}`;
        const start = performance.now();
        let s = await snap();
        assert.equal(s.backend, fast ? "skydive" : "computer-use");
        if (strategy === "skydive") {
          const batch = await call("computer_batch", {
            steps: [
              { action: "fill", id: field(s, "Search query").id, text },
              { action: "fill", id: field(s, "Note").id, text: "中文 note" },
              { action: "click", id: button(s).id },
            ],
            snapshotBundleId: bundle,
          });
          assert(batch.ok, JSON.stringify(batch));
          s = batch.observation;
        } else {
          await call("computer_fill", { id: field(s, "Search query").id, text });
          s = await snap();
          await call("computer_fill", { id: field(s, "Note").id, text: "中文 note" });
          s = await snap();
          await call("computer_click", { id: button(s).id });
          s = await snap();
        }
        const durationMs = performance.now() - start;
        assert(
          s.nodes.some(
            (n) =>
              typeof n.value === "string" && n.value.includes(`Results for ${text} | 中文 note`),
          ),
          "postcondition not visible",
        );
        const proof = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"));
        assert.equal(proof.search, text);
        assert.equal(proof.note, "中文 note");
        report.runs.push({
          round,
          backend: strategy,
          durationMs,
          calls,
          responseBytes: bytes,
          count: proof.count,
          success: true,
        });
        console.error("SKYDIVE_BENCH", JSON.stringify(report.runs.at(-1)));
      }
    }
    // A large workspace must not make computer operations depend on other sessions' grants.
    await toggle(true);
    const workspacePath = root + "/workspace.json";
    const originalWorkspace = await readFile(workspacePath, "utf8");
    const expanded = JSON.parse(originalWorkspace);
    for (let i = 0; i < 48; i++)
      expanded.sessions.push({
        id: "perf-session-" + i,
        messages: [{ role: "user", text: "x".repeat(32768) }],
      });
    await writeFile(workspacePath, JSON.stringify(expanded));
    report.largeWorkspace = {
      bytes: Buffer.byteLength(JSON.stringify(expanded)),
      sessions: expanded.sessions.length,
      runs: [],
    };
    try {
      for (let round = 0; round < 8; round++) {
        const text = "large-" + round;
        const start = performance.now();
        const s = await snap();
        const batch = await call("computer_batch", {
          steps: [
            { action: "fill", id: field(s, "Search query").id, text },
            { action: "fill", id: field(s, "Note").id, text: "large note" },
            { action: "click", id: button(s).id },
          ],
          snapshotBundleId: bundle,
        });
        assert(batch.ok);
        const proof = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"));
        assert.equal(proof.search, text);
        assert.equal(proof.note, "large note");
        report.largeWorkspace.runs.push({ durationMs: performance.now() - start, success: true });
      }
    } finally {
      await writeFile(workspacePath, originalWorkspace);
    }
    // Exercise the maximum batch length, checking the application's independent callback.
    const stressStart = performance.now();
    for (let round = 0; round < 8; round++) {
      const s = await snap();
      const steps = [];
      let lastSearch, lastNote;
      for (let i = 0; i < 15; i++) {
        const isSearch = i % 2 === 0;
        const text = `stress-${round}-${i}`;
        steps.push({ action: "fill", id: field(s, isSearch ? "Search query" : "Note").id, text });
        if (isSearch) lastSearch = text;
        else lastNote = text;
      }
      steps.push({ action: "click", id: button(s).id });
      const batch = await call("computer_batch", { steps, snapshotBundleId: bundle });
      assert(batch.ok);
      assert.equal(batch.completed.length, 16);
      const proof = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"));
      assert.equal(proof.search, lastSearch);
      assert.equal(proof.note, lastNote);
    }
    report.stress = {
      batches: 8,
      steps: 128,
      durationMs: performance.now() - stressStart,
      success: true,
    };
    report.checks.push(
      "Large workspace and repeated maximum-length batches produce exact independent results",
    );
    await toggle(false);
    assert.equal((await call("computer_apps")).backend, "computer-use");
    assert(
      (await callRaw("computer_batch", { steps: [{ action: "activate", bundleId: bundle }] }))
        .isError,
    );
    report.checks.push("Disabling plugin immediately restores Computer Use and rejects batch");
    await toggle(true);
    before = await snap();
    await call("computer_key", { bundleId: bundle, key: "tab" });
    assert(
      (await callRaw("computer_fill", { id: field(before, "Note").id, text: "EXPIRED" })).isError,
    );
    report.checks.push("Process-targeted shortcut executes and invalidates old snapshots");
    report.passed = true;
  } catch (error) {
    report.error = String(error.stack || error);
  } finally {
    await toggle(true).catch(() => {});
    reader.close();
    child.kill();
    await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/result", {
      method: "POST",
      body: JSON.stringify(report),
    });
  }
  assert(report.passed, report.error);
}
for await (const line of createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.method === "initialize") reply(r, { capabilities: {} });
  else if (["thread/start", "thread/resume"].includes(r.method)) {
    config = r.params.config;
    reply(r, { thread: { id: "skydive-qa-thread" } });
  } else if (r.method === "turn/start") {
    reply(r, { turn: { id: "skydive-qa-turn" } });
    notify("turn/started", { turn: { id: "skydive-qa-turn" } });
    try {
      await verify();
      notify("turn/completed", { turn: { id: "skydive-qa-turn", status: "completed" } });
    } catch (error) {
      console.error(error);
      notify("turn/completed", {
        turn: { id: "skydive-qa-turn", status: "failed", error: { message: String(error) } },
      });
    }
  } else if (r.id != null) reply(r, {});
}
