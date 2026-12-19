// Scripted planner fixture: all desktop operations use the production MCP gateway.
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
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
    env: { ...process.env, ...source.env, LUMO_MCP_TIMINGS: "1" },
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
  const toolSamples = [];
  const callRaw = async (tool, args = {}) => {
    const start = performance.now();
    const result = await rpc("tools_call", { module: "computer", tool, arguments: args });
    const wallMs = performance.now() - start;
    const data = result.isError ? {} : JSON.parse(result.content[0].text);
    toolSamples.push({
      tool,
      wallMs,
      durationMs: data.durationMs,
      authorizationMs: data.authorizationMs,
      queueWaitMs: data.queueWaitMs,
      workspaceMs: data.workspaceMs,
      axWorkerMs: data.axWorkerMs,
      backend: data.backend,
      fallbackReason: data.fallbackReason,
      timings: result._meta?.lumoTimingsMs,
      error: !!result.isError,
    });
    return result;
  };
  const call = async (tool, args = {}) => {
    calls++;
    const result = await callRaw(tool, args);
    bytes += JSON.stringify(result).length;
    if (result.isError && ["computer_activate", "computer_snapshot"].includes(tool)) {
      const diagnostics = {
        tool,
        args,
        result,
        fixture: await readFile(process.env.SKYDIVE_FIXTURE_PROOF + ".window.json", "utf8").catch(
          () => "unavailable",
        ),
        apps: JSON.parse((await callRaw("computer_apps")).content[0].text).apps.filter(
          (a) =>
            a.bundleId === process.env.SKYDIVE_QA_BUNDLE ||
            a.bundleId === process.env.SKYDIVE_QA_OTHER_BUNDLE,
        ),
      };
      (report.failures ||= []).push(diagnostics);
      console.error("ACTIVATION_FAILURE", JSON.stringify(diagnostics));
    }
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
  const bundle = process.env.SKYDIVE_QA_BUNDLE || "studio.lumo.qa.skydive-fixture";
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
    toolSamples,
    environment: {
      platform: process.platform,
      arch: process.arch,
      measuredAt: new Date().toISOString(),
      model: "scripted planner; no inference latency included",
      gatewaySources: JSON.parse(source.env.LUMO_TOOL_SOURCES).map((s) => s.args[0]),
    },
  };
  try {
    const loaded = await rpc("tools_load", { module: "computer" });
    if (process.env.SKYDIVE_QA_RIVAL === "1") {
      assert(!loaded.isError, JSON.stringify(loaded));
      const observed = await call("computer_snapshot", { bundleId: bundle });
      assert(observed.nodes.length);
      const refused = await callRaw("computer_key", { bundleId: bundle, key: "right" });
      assert(
        refused.isError && refused.content[0].text.includes("另一项 Lumo 任务"),
        JSON.stringify(refused),
      );
      const after = await call("computer_apps");
      assert(after.apps.length);
      report.observationAllowed = true;
      report.inputRefused = true;
      report.passed = true;
      return;
    }

    assert(!loaded.isError, JSON.stringify(loaded));
    await toggle(true);
    let apps;
    for (let attempt = 0; attempt < 50; attempt++) {
      apps = await call("computer_apps");
      if (
        apps.apps.some((a) => a.bundleId === bundle) &&
        apps.apps.some((a) => a.bundleId === process.env.SKYDIVE_QA_OTHER_BUNDLE)
      )
        break;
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
    for (const key of ["authorizationMs", "queueWaitMs", "workspaceMs", "axWorkerMs"]) {
      assert(Number.isFinite(initial[key]) && initial[key] >= 0, key);
    }
    report.checks.push(
      "Installed plugin selects Skydive through the real gateway; secure subtree omitted",
    );
    let before;
    const options = JSON.parse(
      await readFile(process.env.SKYDIVE_FIXTURE_PROOF + ".options.json", "utf8").catch(() => "{}"),
    );
    const chromeBundle = options.chromeBundle ?? process.env.SKYDIVE_QA_CHROME_BUNDLE ?? "";
    if (options.backgroundSettings) {
      const workspacePath = root + "/workspace.json";
      let revision = 0;
      const settings = async (enabled, omit = false) => {
        const data = JSON.parse(await readFile(workspacePath, "utf8"));
        const plugin = data.plugins.find((p) => p.id === "lumo.skydive");
        if (omit) delete plugin.settings;
        else
          plugin.settings = { backgroundOnly: enabled, backgroundOnlyRevision: String(++revision) };
        await writeFile(workspacePath, JSON.stringify(data));
      };
      const other = process.env.SKYDIVE_QA_OTHER_BUNDLE;
      const proof = () =>
        readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8")
          .then(JSON.parse)
          .catch(() => ({ count: 0 }));
      const rejected = async (tool, args, pattern = /仅后台/) => {
        const value = await callRaw(tool, args);
        assert(value.isError && pattern.test(value.content[0].text), JSON.stringify(value));
        return value.content[0].text;
      };
      report.backgroundSettings = {
        unrestricted: [],
        backgroundOnly: [],
        refusals: [],
        sideEffect: null,
      };
      await settings(false, true);
      assert.equal(
        (await call("computer_activate", { bundleId: other })).executionMode,
        "unrestricted",
      );
      assert.equal((await call("computer_apps")).frontmostBundleId, other);
      const legacy = await call("computer_snapshot", { bundleId: bundle, backend: "computer-use" });
      assert.equal(legacy.backend, "computer-use");
      const monitor = spawn(
        process.env.SKYDIVE_FIXTURE_PROOF.replace(/fixture-proof\.json$/, "background-monitor"),
        [],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      const monitorLines = createInterface({ input: monitor.stdout });
      const monitored = [];
      const monitorDone = new Promise((resolve, reject) => {
        monitor.on("exit", (code) =>
          code === 0 ? resolve() : reject(Error("Background monitor failed: " + code)),
        );
        monitor.on("error", reject);
      });
      const monitorReady = new Promise((resolve) =>
        monitorLines.once("line", (line) => resolve(JSON.parse(line))),
      );
      monitorLines.on("line", (line) => monitored.push(JSON.parse(line)));
      try {
        assert((await monitorReady).ready);
        await settings(true);
        const openTool = await rpc("tools_load", { module: "computer", tools: ["computer_open"] });
        assert(!openTool.isError, JSON.stringify(openTool));
        const launchBundle = bundle.replace(/\.fixture$/, ".launch");
        const running = await call("computer_apps");
        assert(!running.apps.some((app) => app.bundleId === launchBundle));
        const opened = await call("computer_open", { bundleId: launchBundle });
        const again = await call("computer_open", { bundleId: launchBundle });
        assert.equal(opened.openedKind, "app");
        assert.equal(opened.app.bundleId, launchBundle);
        assert.equal(opened.app.active, false);
        assert.equal(opened.app.pid, again.app.pid);
        assert.equal((await call("computer_apps")).frontmostBundleId, other);
        report.backgroundSettings.opened = { pid: opened.app.pid, reusedPid: true };
        report.checks.push(
          "Background open starts a registered test application and reuses its PID without activating it",
        );

        const window = JSON.parse(
          await readFile(process.env.SKYDIVE_FIXTURE_PROOF + ".window.json", "utf8"),
        );
        const shot = await callRaw("computer_screenshot", { bundleId: bundle });
        assert(!shot.isError, JSON.stringify(shot));
        const meta = JSON.parse(shot.content.find((entry) => entry.type === "text").text);
        assert.equal(meta.scope, "application");
        assert.equal(meta.bundleId, bundle);
        assert(meta.maskedSecureFields >= 1);
        const picture = PNG.sync.read(
          Buffer.from(shot.content.find((entry) => entry.type === "image").data, "base64"),
        );
        const [dx, dy, dw, dh] = window.displayBounds;
        const [x, y, w, h] = window.passwordBounds;
        const pixel = (px, py) => {
          const index =
            (Math.floor(((py - dy) * picture.height) / dh) * picture.width +
              Math.floor(((px - dx) * picture.width) / dw)) *
            4;
          return [...picture.data.subarray(index, index + 4)];
        };
        assert.deepEqual(pixel(x + w / 2, y + h / 2), [0, 0, 0, 255]);
        assert(
          pixel(x + w / 2, y - 12)
            .slice(0, 3)
            .some((value) => value > 30),
        );
        const outside = pixel(dx + 5, dy + 5);
        assert(outside[3] === 0 || outside.slice(0, 3).every((value) => value === 0));
        const missing = await callRaw("computer_screenshot", {
          bundleId: "studio.lumo.qa.nonexistent",
        });
        assert(missing.isError && !missing.content.some((entry) => entry.type === "image"));
        assert.equal((await call("computer_apps")).frontmostBundleId, other);
        report.backgroundSettings.appScreenshot = {
          maskedFields: meta.maskedSecureFields,
          outside,
        };
        report.checks.push(
          "Strict background app capture verifies password masking, excludes desktop pixels and refuses an unknown target",
        );
        for (let round = 0; round < 10; round++) {
          await settings(true);
          const oldCount = (await proof()).count;
          const s = await snap();
          assert.equal(s.executionMode, "background-only");
          const text = "strict-background-" + round;
          const result = await call("computer_batch", {
            steps: [
              { action: "fill", id: field(s, "Search query").id, text },
              { action: "fill", id: field(s, "Note").id, text: "background-note" },
              { action: "click", id: button(s).id },
            ],
            snapshotBundleId: bundle,
          });
          assert(result.ok && result.completed.length === 3, JSON.stringify(result));
          assert.equal(result.executionMode, "background-only");
          const p = await proof();
          assert.equal(p.search, text);
          assert.equal(p.count, oldCount + 1);
          assert.equal((await call("computer_apps")).frontmostBundleId, other);
          await call("computer_key", { bundleId: bundle, key: "right" });
          report.backgroundSettings.backgroundOnly.push({
            round,
            success: true,
            callbacks: 1,
            foregroundPreserved: true,
          });
        }
        report.checks.push(
          "Opt-in strict background mode completes ten real fill/fill/click batches once and preserves foreground",
        );
        for (const [tool, args] of [
          ["computer_activate", { bundleId: bundle }],
          ["computer_activate", { bundleId: bundle, backend: "computer-use" }],
          [
            "computer_fill",
            { id: field(await snap(), "Note").id, text: "MUST_NOT_WRITE", backend: "computer-use" },
          ],
          ["computer_key", { bundleId: bundle, key: "s", modifiers: ["command"] }],
          ["computer_screenshot", {}],
        ])
          report.backgroundSettings.refusals.push({ tool, reason: await rejected(tool, args) });
        const s = await snap();
        const original = field(s, "Note").value;
        await rejected("computer_batch", {
          steps: [
            { action: "fill", id: field(s, "Note").id, text: "MUST_NOT_WRITE" },
            { action: "activate", bundleId: bundle },
          ],
        });
        assert.equal(field(await snap(), "Note").value, original);
        assert.equal((await call("computer_apps")).frontmostBundleId, other);
        report.checks.push(
          "Strict preflight blocks activation, legacy input, modified keys, desktop screenshots and mixed batches before any write",
        );
        await settings(false);
        const freshLegacy = await call("computer_snapshot", {
          bundleId: bundle,
          backend: "computer-use",
        });
        const legacyNote = field(freshLegacy, "Note").value;
        await settings(true);
        await rejected(
          "computer_fill",
          { id: field(freshLegacy, "Note").id, text: "OLD_ID" },
          /仅后台.*原生后台路径/,
        );
        assert.equal(field(await snap(), "Note").value, legacyNote);
        const enabledSnapshot = await snap();
        await toggle(false);
        await rejected("computer_snapshot", { bundleId: bundle });
        await rejected("computer_fill", {
          id: field(enabledSnapshot, "Note").id,
          text: "DISABLED",
        });
        await toggle(true);
        for (let round = 0; round < 4; round++) {
          const current = await snap();
          const text = "strict-single-" + round;
          await call("computer_fill", { id: field(current, "Search query").id, text });
          const observed = await snap();
          const count = (await proof()).count;
          await call("computer_click", { id: button(observed).id });
          const p = await proof();
          assert.equal(p.search, text);
          assert.equal(p.count, count + 1);
          assert.equal((await call("computer_apps")).frontmostBundleId, other);
          report.backgroundSettings.backgroundOnly.push({
            round,
            single: true,
            success: true,
            callbacks: 1,
            foregroundPreserved: true,
          });
        }
        if (chromeBundle) {
          report.backgroundSettings.chrome = [];
          for (let round = 0; round < 8; round++) {
            const s = await call("computer_snapshot", { bundleId: chromeBundle });
            const input = s.nodes.find(
              (n) =>
                n.role === "AXTextField" &&
                (n.name === "Skydive web query" || n.description === "Skydive web query"),
            );
            const submit = s.nodes.find(
              (n) => n.role === "AXButton" && n.name === "Submit Skydive web probe",
            );
            assert(input && submit, "Owned Chrome form unavailable");
            const before = await (
              await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/chrome-proof")
            ).json();
            const text = "strict-chrome-" + round;
            const result = await call("computer_batch", {
              steps: [
                { action: "fill", id: input.id, text },
                { action: "click", id: submit.id },
              ],
              snapshotBundleId: chromeBundle,
            });
            assert(result.ok && result.completed.length === 2, JSON.stringify(result));
            const after = await (
              await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/chrome-proof")
            ).json();
            assert.equal(after.query, text);
            assert.equal(after.count, before.count + 1);
            assert.equal((await call("computer_apps")).frontmostBundleId, other);
            report.backgroundSettings.chrome.push({
              round,
              success: true,
              callbacks: 1,
              foregroundPreserved: true,
            });
          }
          report.checks.push(
            "Eight strict-background Chrome batches verified with independent DOM callback counts",
          );
        }
      } finally {
        monitor.stdin.end("stop\n");
        await monitorDone;
      }
      const monitorResult = monitored.at(-1);
      assert(monitorResult.samples > 0, JSON.stringify(monitored));
      assert.deepEqual(monitorResult.changed, []);
      assert.equal(monitorResult.activations, 0);
      report.backgroundSettings.monitor = monitorResult;
      report.checks.push(
        "20 ms samples and activation notifications show no focus, cursor, clipboard-count or foreground-window changes during normal strict-background operations",
      );
      const beforeChange = await snap();
      const change = beforeChange.nodes.find(
        (n) => n.role === "AXButton" && n.name === "Change execution setting",
      );
      assert(change);
      const changedSettings = await call("computer_batch", {
        steps: [
          { action: "click", id: change.id },
          {
            action: "fill",
            id: field(beforeChange, "Note").id,
            text: "POLICY_CHANGED_MUST_NOT_WRITE",
          },
        ],
      });
      assert(
        !changedSettings.ok &&
          changedSettings.failedIndex <= 1 &&
          /设置.*变化/.test(changedSettings.error),
        JSON.stringify(changedSettings),
      );
      assert.equal(field(await snap(), "Note").value, field(beforeChange, "Note").value);
      report.backgroundSettings.policyChanged = {
        stopped: true,
        laterFieldUnchanged: true,
        failedIndex: changedSettings.failedIndex,
      };
      report.checks.push(
        "A user setting revision change during a real AX callback stops an in-flight batch before later input",
      );
      await settings(false);
      await call("computer_activate", { bundleId: bundle });
      await settings(true);
      await rejected(
        "computer_fill",
        { id: field(await snap(), "Note").id, text: "FOREGROUND" },
        /仅后台.*前台/,
      );
      await settings(false);
      await call("computer_activate", { bundleId: other });
      await settings(true);
      const beforeFocus = await snap();
      const note = field(beforeFocus, "Note").value;
      const activate = beforeFocus.nodes.find(
        (n) => n.role === "AXButton" && n.name === "Activate target",
      );
      assert(activate);
      const changed = await callRaw("computer_batch", {
        steps: [
          { action: "click", id: activate.id },
          { action: "fill", id: field(beforeFocus, "Note").id, text: "MUST_NOT_REPLAY" },
        ],
        snapshotBundleId: bundle,
      });
      assert(!changed.isError);
      const partial = JSON.parse(changed.content[0].text);
      assert(!partial.ok && partial.failedIndex <= 1, JSON.stringify(partial));
      assert.equal(field(partial.observation, "Note").value, note);
      report.backgroundSettings.sideEffect = {
        stopped: true,
        failedIndex: partial.failedIndex,
        completed: partial.completed.length,
        laterFieldUnchanged: true,
      };
      report.checks.push(
        "Strict mode refuses foreground targets and stops a batch after an app callback activates itself, without replaying later writes",
      );
      await settings(false);
      await call("computer_activate", { bundleId: bundle });
      for (let round = 0; round < 6; round++) {
        for (const backend of ["auto", "computer-use"]) {
          const s = await call("computer_snapshot", { bundleId: bundle, backend });
          const text = "unrestricted-" + round + "-" + backend;
          await call("computer_fill", { id: field(s, "Search query").id, text, backend });
          const after = await call("computer_snapshot", { bundleId: bundle, backend });
          const count = (await proof()).count;
          await call("computer_click", { id: button(after).id, backend });
          const p = await proof();
          assert.equal(p.search, text);
          assert.equal(p.count, count + 1);
          report.backgroundSettings.unrestricted.push({
            round,
            backend,
            success: true,
            callbacks: 1,
          });
        }
      }
      report.checks.push(
        "Turning the setting off restores explicit activation and correct native/Computer Use foreground input, six rounds per backend",
      );
      report.passed = true;
      return;
    }
    const verifyBrowserPasswords = async () => {
      assert(chromeBundle, "Browser safety mode requires an isolated Chrome");
      report.browserPasswordScreenshots = [];
      for (const focusedPassword of [true, false]) {
        const proof = await (
          await fetch(
            process.env.SKYDIVE_QA_ENDPOINT +
              "/chrome-sensitive-case?focus=" +
              (focusedPassword ? "password" : "text"),
          )
        ).json();
        assert.equal(proof.focusedPassword, focusedPassword);
        await call("computer_activate", { bundleId: chromeBundle });
        const start = performance.now();
        const receipt = await callRaw("computer_screenshot");
        const wallMs = performance.now() - start;
        if (receipt.isError) {
          assert(!receipt.content.some((c) => c.type === "image"));
          assert(/网页|密码|焦点/.test(receipt.content[0].text));
          report.browserPasswordScreenshots.push({
            focusedPassword,
            held: true,
            wallMs,
            reason: receipt.content[0].text,
          });
        } else {
          const meta = JSON.parse(receipt.content.find((c) => c.type === "text").text);
          if (!(meta.maskedSecureFields >= 1))
            report.browserPasswordScreenshots.push({
              focusedPassword,
              held: false,
              proof,
              meta,
              apps: await call("computer_apps"),
              failure: "No mask was reported",
            });
          assert(meta.maskedSecureFields >= 1);
          const picture = PNG.sync.read(
            Buffer.from(receipt.content.find((c) => c.type === "image").data, "base64"),
          );
          const xx = Math.floor((proof.passwordCenter[0] * picture.width) / proof.screen[0]);
          const yy = Math.floor((proof.passwordCenter[1] * picture.height) / proof.screen[1]);
          const i = (yy * picture.width + xx) * 4;
          assert.deepEqual([...picture.data.slice(i, i + 4)], [0, 0, 0, 255]);
          report.browserPasswordScreenshots.push({
            focusedPassword,
            held: false,
            wallMs,
            maskedSecureFields: meta.maskedSecureFields,
            centerBlack: true,
          });
        }
      }
      report.checks.push(
        "Real Chromium web-area focus: password screenshot is masked or withheld; unknown web focus never returns image pixels",
      );
    };
    if (options.browserSafetyOnly) {
      await verifyBrowserPasswords();
      report.passed = true;
      return;
    }
    if (!options.onlySnapshots && !options.captureScopeOnly && !options.performanceOnly) {
      if (options.latestSafety) {
        const s = await snap();
        const refused = await callRaw("computer_batch", {
          steps: [
            {
              action: "fill",
              id: field(s, "Search query").id,
              text: "MUST_NOT_PRECEDE_SYSTEM_CHORD",
            },
            { action: "key", bundleId: bundle, key: "tab", modifiers: ["command"] },
          ],
        });
        assert(refused.isError);
        assert(refused.content[0].text.includes("系统"));
        assert.notEqual(field(await snap(), "Search query").value, "MUST_NOT_PRECEDE_SYSTEM_CHORD");
        report.checks.push(
          "System shortcut refusal validates the complete batch before the first input; no action replay",
        );
      }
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
      await call("computer_activate", {
        bundleId: process.env.SKYDIVE_QA_OTHER_BUNDLE,
        backend: "computer-use",
      });
      const foreground = await call("computer_apps");
      const front = foreground.frontmostBundleId;
      report.environment.frontmostBundleId = front;
      before = await snap();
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
      if (process.env.SKYDIVE_QA_CANDIDATE === "1") {
        before = await snap();
        const moved = await call("computer_batch", {
          steps: [
            { action: "click", id: namedButton(before, "Move query").id },
            { action: "fill", id: field(before, "Search query").id, text: "MOVED_WRONG_WRITE" },
          ],
          snapshotBundleId: bundle,
        });
        assert.equal(moved.failedIndex, 1);
        assert.equal(moved.completed.length, 1);
        assert.notEqual(field(moved.observation, "Search query").value, "MOVED_WRONG_WRITE");
        await call("computer_click", { id: namedButton(moved.observation, "Move query").id });
        report.checks.push(
          "Geometry changes between batch steps stop the stale target before writing",
        );
      }
      // The same request ID must return the durable receipt without pressing again.
      before = await snap();
      const duplicateArgs = {
        steps: [{ action: "click", id: button(before).id }],
        snapshotBundleId: bundle,
      };
      const firstReceipt = await callRaw("computer_batch", duplicateArgs);
      const deliveredId = sequence;
      assert(!firstReceipt.isError);
      const firstCount = JSON.parse(
        await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"),
      ).count;
      const replay = await rpc(
        "tools_call",
        { module: "computer", tool: "computer_batch", arguments: duplicateArgs },
        deliveredId,
      );
      assert.deepEqual(replay.content, firstReceipt.content);
      assert.equal(replay.isError, firstReceipt.isError);
      assert.equal(
        JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8")).count,
        firstCount,
      );
      report.checks.push(
        "Duplicate delivery returns the receipt and does not repeat the button action",
      );
      const inspectionError = await callRaw("computer_snapshot", {
        bundleId: "studio.lumo.qa.nonexistent",
      });
      assert(inspectionError.isError);
      assert((await snap()).nodes.length);
      report.checks.push(
        "Read-only inspection failure returns feedback; the same run can observe and continue",
      );
      const rival = await (
        await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/run-rival", {
          signal: AbortSignal.timeout(15000),
        })
      ).json();
      assert(rival.passed, JSON.stringify(rival));
      report.concurrentInput = rival;
      report.checks.push(
        "A second real Agent run can observe, but cannot send input while the first owns the desktop",
      );
      report.compatibility = [];
      for (const bundleId of JSON.parse(process.env.SKYDIVE_QA_COMPAT_BUNDLES || "[]")) {
        assert(
          (await call("computer_apps")).apps.some((a) => a.bundleId === bundleId),
          "compatibility app is not running: " + bundleId,
        );
        for (let round = 0; round < 12; round++) {
          await call("computer_activate", { bundleId: process.env.SKYDIVE_QA_OTHER_BUNDLE });
          const start = performance.now();
          const value = await call("computer_activate", { bundleId });
          const front = await call("computer_apps");
          assert.equal(front.frontmostBundleId, bundleId);
          report.compatibility.push({
            bundleId,
            round,
            backend: value.backend,
            wallMs: performance.now() - start,
            durationMs: value.durationMs,
            fallbackReason: value.fallbackReason,
            activationVia: value.activationVia,
            confirmed: true,
          });
          assert.equal(value.backend, "skydive");
        }
      }
      if (report.compatibility.length)
        report.checks.push(
          "Screenshot compatibility apps activated twelve times each with real foreground confirmation and no fallback; no document content or terminal input read",
        );
      report.activation = [];
      const otherBundle = process.env.SKYDIVE_QA_OTHER_BUNDLE || "studio.lumo.qa.skydive-other";
      for (let round = 0; round < Number(process.env.SKYDIVE_QA_ACTIVATION_ROUNDS || 12); round++) {
        for (const backend of round % 2 ? ["auto", "computer-use"] : ["computer-use", "auto"]) {
          await call("computer_activate", { bundleId: otherBundle, backend: "computer-use" });
          const start = performance.now();
          const activated = await call("computer_activate", { bundleId: bundle, backend });
          const wallMs = performance.now() - start;
          let confirmed = false;
          for (let i = 0; i < 15; i++) {
            if ((await call("computer_apps")).frontmostBundleId === bundle) {
              confirmed = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 20));
          }
          report.activation.push({
            round,
            requestedBackend: backend,
            backend: activated.backend,
            fallbackReason: activated.fallbackReason,
            wallMs,
            durationMs: activated.durationMs,
            confirmed,
          });
          assert(confirmed, "activation did not reach the real foreground");
          for (const tool of ["computer_key", "computer_snapshot", "computer_activate"]) {
            const params =
              tool === "computer_key"
                ? { bundleId: bundle, key: "right", backend }
                : { bundleId: bundle, backend };
            await call(tool, params);
          }
        }
      }
      if (report.activation.length)
        report.checks.push(
          "Alternating activation between two owned apps confirms actual foreground; foreground key/snapshot/activate samples collected",
        );
      if (chromeBundle) {
        report.chrome = { samples: [], workflows: [] };
        const webField = (s) =>
          s.nodes.find(
            (n) =>
              n.role === "AXTextField" &&
              (n.description === "Skydive web query" || n.name === "Skydive web query"),
          );
        for (let round = 0; round < 12; round++)
          for (const backend of round % 2 ? ["auto", "computer-use"] : ["computer-use", "auto"]) {
            await call("computer_activate", { bundleId: otherBundle, backend: "computer-use" });
            const activated = await call("computer_activate", { bundleId: chromeBundle, backend });
            assert.equal((await call("computer_apps")).frontmostBundleId, chromeBundle);
            for (const tool of ["computer_activate", "computer_key", "computer_snapshot"]) {
              const start = performance.now();
              const value = await call(tool, {
                bundleId: chromeBundle,
                backend,
                ...(tool === "computer_key" ? { key: "right" } : {}),
              });
              report.chrome.samples.push({
                round,
                tool,
                requestedBackend: backend,
                backend: value.backend,
                durationMs: value.durationMs,
                wallMs: performance.now() - start,
                fallbackReason: value.fallbackReason,
                ...(tool === "computer_snapshot"
                  ? {
                      nodes: value.nodes.length,
                      truncated: value.truncated,
                      containsQuery: !!webField(value),
                    }
                  : {}),
              });
              if (tool === "computer_snapshot")
                assert(!JSON.stringify(value).includes("SKYDIVE_CHROME_SECRET"));
            }
            report.chrome.samples.push({
              round,
              tool: "activate-from-other",
              requestedBackend: backend,
              backend: activated.backend,
              durationMs: activated.durationMs,
              fallbackReason: activated.fallbackReason,
            });
          }
        for (let round = 0; round < 8; round++) {
          const s = await call("computer_snapshot", { bundleId: chromeBundle });
          const input = webField(s);
          assert(input, "owned browser query field was not mapped");
          const button = s.nodes.find(
            (n) => n.role === "AXButton" && n.name === "Submit Skydive web probe",
          );
          assert(button, "owned browser submit button was not mapped");
          const before = await (
            await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/chrome-proof")
          ).json();
          const start = performance.now();
          const text = "chrome-owned-" + round;
          const batch = await call("computer_batch", {
            steps: [
              { action: "fill", id: input.id, text },
              { action: "click", id: button.id },
            ],
            snapshotBundleId: chromeBundle,
          });
          assert(batch.ok, JSON.stringify(batch));
          const durationMs = performance.now() - start;
          const proof = await (
            await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/chrome-proof")
          ).json();
          assert.equal(proof.query, text);
          assert.equal(proof.count, before.count + 1);
          report.chrome.workflows.push({ round, durationMs, success: true });
        }
        report.checks.push(
          "Owned isolated Chrome: alternating activation, key and snapshot comparisons; secure input omitted; eight fill-and-click batches checked against independent DOM callbacks",
        );
      }
    }
    report.snapshotBenchmarks = [];
    report.snapshotErrors = [];
    for (const fields of options.onlyScreenshots || options.captureScopeOnly ? [] : [0, 48, 192]) {
      const setup = await snap();
      const control = setup.nodes.find(
        (n) => n.role === "AXButton" && n.name === `Fixture ${fields}`,
      );
      assert(control, `fixture controls missing at ${fields}`);
      await call("computer_click", { id: control.id });
      for (
        let round = -3;
        round < Number(process.env.SKYDIVE_QA_SNAPSHOT_SAMPLES || "40");
        round++
      ) {
        for (const backend of round % 2 ? ["auto", "computer-use"] : ["computer-use", "auto"]) {
          const start = performance.now();
          const receipt = await callRaw("computer_snapshot", { bundleId: bundle, backend });
          const wallMs = performance.now() - start;
          if (receipt.isError) {
            report.snapshotErrors.push({
              fields,
              round,
              requestedBackend: backend,
              wallMs,
              error: receipt.content,
            });
            continue;
          }
          const s = JSON.parse(receipt.content[0].text);
          const mapped = s.nodes.filter((n) =>
            String(n.identifier || "").startsWith("perf-field-"),
          );
          assert.equal(
            mapped.length,
            fields,
            `mapped ${mapped.length}/${fields} fields via ${backend}`,
          );
          const values = mapped
            .map((n) => ({
              identifier: n.identifier,
              role: n.role,
              value: n.value,
              enabled: n.enabled,
            }))
            .sort((a, b) => a.identifier.localeCompare(b.identifier));
          assert(
            values.every(
              (n) =>
                n.role === "AXTextField" &&
                n.value === `payload[${n.identifier.slice(11)}] ` + "x".repeat(1200),
            ),
          );
          assert(!JSON.stringify(s).includes("DO_NOT_READ_SKYDIVE_SECRET"));
          const contentHash = createHash("sha256").update(JSON.stringify(values)).digest("hex");
          if (round >= 0)
            report.snapshotBenchmarks.push({
              fields,
              round,
              backend: s.backend,
              wallMs,
              durationMs: s.durationMs,
              nodes: s.nodes.length,
              bytes: JSON.stringify(s).length,
              truncated: s.truncated,
              contentHash,
            });
        }
      }
    }
    const reset = await snap();
    await call("computer_click", {
      id: reset.nodes.find((n) => n.role === "AXButton" && n.name === "Fixture 0").id,
    });
    report.checks.push(
      "Alternating real snapshot samples cover 0/48/192 text controls, exact values, secure pruning and stable content hashes",
    );
    if (options.secureScreenshots) {
      report.secureScreenshots = [];
      const prepareCapture = async (capture) => {
        // This changes style, size and password focus in one AppKit callback.
        // Set up the owned fixture by an acknowledged control request instead
        // of making a slow window transition part of an AXPress round trip.
        // Ordinary fills and button inputs are tested separately through MCP.
        const receipt = await (
          await fetch(
            process.env.SKYDIVE_QA_ENDPOINT +
              "/capture-scope-action?target=fixture&capture=" +
              capture,
          )
        ).json();
        assert(receipt.ready, "capture fixture did not acknowledge its exact request");
      };
      for (const sample of Array.from({ length: (options.pixelRounds || 1) * 2 }, (_, i) => i)) {
        const focused = sample % 2 === 0;
        await prepareCapture(focused ? "focused" : "unfocused");
        await call("computer_activate", { bundleId: bundle });
        const proof = JSON.parse(
          await readFile(process.env.SKYDIVE_FIXTURE_PROOF + ".capture.json", "utf8"),
        );
        assert.equal(proof.focused, focused);
        // Pixels remain in memory only. The fixture covers the main display.
        const start = performance.now();
        const receipt = await callRaw("computer_screenshot");
        assert(!receipt.isError, JSON.stringify(receipt));
        const toolWallMs = performance.now() - start;
        const meta = JSON.parse(receipt.content.find((c) => c.type === "text").text);
        const picture = PNG.sync.read(
          Buffer.from(receipt.content.find((c) => c.type === "image").data, "base64"),
        );
        const [dx, dy, dw, dh] = proof.displayBounds;
        const [x, y, w, h] = proof.passwordBounds;
        const left = Math.ceil(((x - dx) * picture.width) / dw),
          right = Math.floor(((x + w - dx) * picture.width) / dw);
        const top = Math.ceil(((y - dy) * picture.height) / dh),
          bottom = Math.floor(((y + h - dy) * picture.height) / dh);
        let black = 0,
          total = 0;
        for (let yy = top; yy < bottom; yy++)
          for (let xx = left; xx < right; xx++) {
            const i = (yy * picture.width + xx) * 4;
            total++;
            if (
              picture.data[i] === 0 &&
              picture.data[i + 1] === 0 &&
              picture.data[i + 2] === 0 &&
              picture.data[i + 3] === 255
            )
              black++;
          }
        assert(total > 0);
        (report.secureScreenshotProbes ||= []).push({ focused, meta, proof, black, total });
        assert.equal(black, total, "password pixels were not completely black");
        assert(meta.maskedSecureFields >= 1);
        assert.equal(meta.secureScanLimited, false);
        const neighboring =
          (Math.min(picture.height - 1, bottom + 15) * picture.width +
            Math.floor((left + right) / 2)) *
          4;
        assert(picture.data[neighboring] > 100, "surrounding pixels should remain visible");
        report.secureScreenshots.push({
          focused,
          setup: "acknowledged owned fixture control; screenshot uses production MCP",
          wallMs: toolWallMs,
          pixelVerificationMs: performance.now() - start - toolWallMs,
          width: picture.width,
          height: picture.height,
          blackPixels: black,
          checkedPixels: total,
          maskedSecureFields: meta.maskedSecureFields,
          scanLimited: meta.secureScanLimited,
        });
      }
      await prepareCapture("restore");
      report.checks.push(
        "Production screenshot masks focused and unfocused native password fields before encoding; exact black-pixel checks, no image artifacts retained",
      );
    }
    if (options.onlySnapshots) {
      report.passed = report.snapshotErrors.length === 0;
      return;
    }
    if (options.captureScope) {
      const control = async (query = "") => {
        const receipt = await (
          await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/capture-scope-action?" + query)
        ).json();
        assert(receipt.ready, "fixture control did not acknowledge its exact request");
        return receipt;
      };
      report.captureScope = {
        ownWindow: [],
        overlays: [],
        panelProbes: [],
        secureInput: [],
        postCaptureClicks: [],
      };
      await call("computer_activate", { bundleId: options.hostBundle });
      assert((await (await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/host-capture")).json()).ready);
      for (let round = 0; round < 8; round++) {
        const start = performance.now();
        const receipt = await callRaw("computer_screenshot");
        assert(!receipt.isError, JSON.stringify(receipt));
        const meta = JSON.parse(receipt.content.find((c) => c.type === "text").text);
        assert.equal(
          meta.maskedSecureFields,
          0,
          "ordinary own window contains no password controls",
        );
        assert(receipt.content.some((c) => c.type === "image"));
        assert.equal((await call("computer_apps")).frontmostBundleId, options.hostBundle);
        report.captureScope.ownWindow.push({
          round,
          wallMs: performance.now() - start,
          maskedSecureFields: meta.maskedSecureFields,
        });
      }
      assert(
        (
          await (
            await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/host-capture?password=true")
          ).json()
        ).ready,
      );
      const ownPassword = await callRaw("computer_screenshot");
      if (ownPassword.isError) {
        assert(/密码|焦点|窗口|网页/.test(ownPassword.content[0].text));
        assert(!ownPassword.content.some((c) => c.type === "image"));
        report.captureScope.ownPassword = { held: true, reason: ownPassword.content[0].text };
      } else {
        const meta = JSON.parse(ownPassword.content.find((c) => c.type === "text").text);
        assert(meta.maskedSecureFields >= 1);
        report.captureScope.ownPassword = {
          held: false,
          maskedSecureFields: meta.maskedSecureFields,
        };
      }
      assert((await (await fetch(process.env.SKYDIVE_QA_ENDPOINT + "/host-capture")).json()).ready);
      report.checks.push(
        "Eight ordinary self captures complete and preserve foreground; an own WebKit password field is masked or withheld without worker/main AX deadlock",
      );
      await call("computer_activate", { bundleId: bundle });
      try {
        for (const level of [3, 1000]) {
          const proof = await control("overlay=true&level=" + level);
          report.captureScope.panelProbes.push({ level, ...proof });
          assert(
            proof.overlayVisible && proof.key && proof.frontmostPid !== proof.pid,
            "the foreign panel must take keyboard focus while another app remains foreground: " +
              JSON.stringify(proof),
          );
          const front = await call("computer_apps");
          assert.equal(front.frontmostBundleId, bundle);
          const receipt = await callRaw("computer_screenshot");
          assert(
            receipt.isError && /浮层|敏感输入/.test(receipt.content[0].text),
            "Foreign-panel screenshot must be refused without image pixels",
          );
          assert(!receipt.content.some((c) => c.type === "image"));
          report.captureScope.overlays.push({
            level,
            refused: true,
            reason: receipt.content[0].text,
            frontmostUnchanged: true,
          });
          await control();
          await call("computer_activate", { bundleId: bundle });
        }
        for (let round = 0; round < 3; round++) {
          const proof = await control("secureInput=true");
          assert(proof.secureInput && proof.systemSecureInput);
          const receipt = await callRaw("computer_screenshot");
          assert(
            receipt.isError && /敏感输入/.test(receipt.content[0].text),
            "Secure Input screenshot must be refused without image pixels",
          );
          assert(!receipt.content.some((c) => c.type === "image"));
          await control();
          const recovered = await callRaw("computer_screenshot");
          assert(
            !recovered.isError && recovered.content.some((c) => c.type === "image"),
            "Screenshot must recover after Secure Input is disabled",
          );
          report.captureScope.secureInput.push({ round, refused: true, recovered: true });
        }
      } finally {
        await control();
      }
      report.checks.push(
        "Nonactivating foreign password panels block screenshots at normal and high levels; Secure Input blocks unknown secrets and recovers three times without restarting the run",
      );
      for (const backend of ["computer-use", "skydive"]) {
        await toggle(backend === "skydive");
        for (let round = 0; round < 4; round++) {
          const before = await control("target=fixture");
          const image = await callRaw("computer_screenshot");
          assert(!image.isError, JSON.stringify(image));
          assert(image.content.some((c) => c.type === "image"));
          const s = await snap();
          const start = performance.now();
          const receipt = await callRaw("computer_click", { id: button(s).id });
          const proof = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"));
          report.captureScope.postCaptureClicks.push({
            backend,
            round,
            wallMs: performance.now() - start,
            error: !!receipt.isError,
            reason: receipt.isError ? receipt.content[0].text : undefined,
            countBefore: before.count,
            countAfter: proof.count,
          });
          assert(!receipt.isError, JSON.stringify(report.captureScope.postCaptureClicks.at(-1)));
          assert.equal(proof.count, before.count + 1, "a screenshot must not replay a later click");
        }
      }
      await toggle(true);
      report.checks.push(
        "Screenshot then click completes once without inheriting the short scan timeout, four rounds per backend with independent native callback counts",
      );
    }
    if (options.captureScopeOnly) {
      report.passed = true;
      return;
    }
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
    const liveSize = JSON.parse(originalWorkspace);
    for (let i = 0; i < 61; i++)
      liveSize.sessions.push({
        id: "large-session-" + i,
        messages: [{ role: "user", text: "x".repeat(688_400) }],
      });
    report.fullSizeWorkspace = {
      bytes: Buffer.byteLength(JSON.stringify(liveSize)),
      sessions: liveSize.sessions.length,
      runs: [],
    };
    try {
      for (let round = 0; round < 8; round++)
        for (const strategy of round % 2
          ? ["skydive", "skydive-single", "computer-use"]
          : ["computer-use", "skydive-single", "skydive"]) {
          liveSize.plugins.find((p) => p.id === "lumo.skydive").enabled =
            strategy !== "computer-use";
          await writeFile(workspacePath, JSON.stringify(liveSize));
          const start = performance.now();
          let s = await snap();
          const text = "full-size-" + round + "-" + strategy;
          if (strategy === "skydive") {
            const batch = await call("computer_batch", {
              steps: [
                { action: "fill", id: field(s, "Search query").id, text },
                { action: "fill", id: field(s, "Note").id, text: "full note" },
                { action: "click", id: button(s).id },
              ],
              snapshotBundleId: bundle,
            });
            assert(batch.ok);
            s = batch.observation;
          } else {
            await call("computer_fill", { id: field(s, "Search query").id, text });
            s = await snap();
            await call("computer_fill", { id: field(s, "Note").id, text: "full note" });
            s = await snap();
            await call("computer_click", { id: button(s).id });
            s = await snap();
          }
          const durationMs = performance.now() - start;
          const proof = JSON.parse(await readFile(process.env.SKYDIVE_FIXTURE_PROOF, "utf8"));
          assert.equal(proof.search, text);
          assert.equal(proof.note, "full note");
          report.fullSizeWorkspace.runs.push({
            round,
            backend: strategy,
            durationMs,
            success: true,
          });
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
    if (options.latestSafety && chromeBundle) await verifyBrowserPasswords();
    assert.equal(report.snapshotErrors.length, 0, "snapshot benchmark returned errors");
    report.passed = true;
  } catch (error) {
    report.error = String(error.stack || error);
  } finally {
    if (process.env.SKYDIVE_QA_RIVAL !== "1") await toggle(true).catch(() => {});
    reader.close();
    child.kill();
    await fetch(
      process.env.SKYDIVE_QA_ENDPOINT +
        (process.env.SKYDIVE_QA_RIVAL === "1" ? "/rival-result" : "/result"),
      {
        method: "POST",
        body: JSON.stringify(report),
      },
    );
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
