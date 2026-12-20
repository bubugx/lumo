import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { build, preview } from "vite";

const output = resolve(process.env.LUMO_CONCIERGE_QA_OUTPUT || "work/qa/lumo-motion");
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-pet-"));
const root = resolve("apps/desktop");
const outDir = join(scratch, "frontend");
const options = { root, configFile: join(root, "vite.config.ts"), build: { outDir } };
await build({
  ...options,
  plugins: [
    {
      name: "lumo-pet-observation",
      enforce: "pre",
      transform(code, id) {
        if (id !== join(root, "src/main.tsx")) return;
        return (
          code +
          `
import { useHub } from "./lib/store";
import { useLumoReceipts } from "./lib/lumo-work-host";
import { lumoWork } from "./lib/lumo-work";
import { petStatus } from "./lib/pet-status";
window.motionQA = { useHub, useLumoReceipts, lumoWork, petStatus };
`
        );
      },
    },
  ],
});
const server = await preview({ ...options, preview: { host: "127.0.0.1", port: 0 } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  recordVideo: { dir: scratch, size: { width: 720, height: 470 } },
});
const forceFallback = process.argv.includes("--no-webgl");
if (forceFallback)
  await context.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      if (String(kind).includes("webgl")) return null;
      return original.call(this, kind, ...args);
    };
  });
const page = await context.newPage();
const pet = await context.newPage();
await pet.setViewportSize({ width: 300, height: 450 });
await pet.addInitScript(() => {
  const callbacks = new Map();
  const events = new Map();
  let sequence = 0;
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "pet" }, currentWebview: { label: "pet" } },
    transformCallback(callback) {
      const id = ++sequence;
      callbacks.set(id, callback);
      return id;
    },
    async invoke(command, args) {
      if (command === "plugin:event|listen") {
        const id = ++sequence;
        events.set(id, { event: args.event, handler: args.handler });
        return id;
      }
      if (command === "load_companion") {
        const bytes = new Uint8Array(await (await fetch("/mascot/lumo.glb")).arrayBuffer());
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 8192)
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        return btoa(binary);
      }
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event, id) {
      events.delete(id);
    },
  };
  window.petQA = {
    ready: () => [...events.values()].some((item) => item.event === "companion-status"),
    receive(payload) {
      for (const item of events.values())
        if (item.event === "companion-status") callbacks.get(item.handler)({ payload });
    },
  };
});
await page.exposeFunction("sendPetStatus", (payload) =>
  pet.evaluate((v) => window.petQA.receive(v), payload),
);
const errors = [],
  checks = [],
  shots = [];
for (const view of [page, pet]) view.on("pageerror", (error) => errors.push(error.message));
const evidence = {
  passed: false,
  checks,
  screenshots: shots,
  controlledState: true,
  actualProductionComponents: true,
  errors,
};
const capture = async (name, target = pet) => {
  const file = `lumo-${name}.png`;
  await target.screenshot({ path: join(output, file) });
  shots.push(file);
};
const pass = (name) => {
  checks.push(name);
  console.log("PASS", name);
};
const update = (parentStatus, childStatus, queuePaused = false) =>
  page.evaluate(
    async ({ parentStatus, childStatus, queuePaused }) => {
      const { useHub, useLumoReceipts, lumoWork, petStatus } = window.motionQA;
      const hub = useHub.getState();
      const root = hub.sessions.find((s) => s.kind === "lumo");
      const make = (s, status) => ({
        ...s,
        status,
        queuePaused,
        queuedMessages:
          ["queued", "paused"].includes(childStatus) && s.id === "motion-child"
            ? [
                {
                  id: "queued-followup",
                  role: "user",
                  name: "你",
                  time: Date.now(),
                  blocks: [{ type: "text", text: "补充验收要求" }],
                },
              ]
            : [],
        messages: s.messages.map((m) => (m.role === "assistant" ? { ...m, status } : m)),
      });
      hub.update({
        sessions: hub.sessions.map((s) =>
          s.id === root.id
            ? make(s, parentStatus)
            : s.id === "motion-child"
              ? make(
                  s,
                  childStatus === "running"
                    ? "thinking"
                    : ["queued", "paused", "stopping"].includes(childStatus)
                      ? "idle"
                      : childStatus,
                )
              : s,
        ),
      });
      useLumoReceipts.setState({
        byParent: {
          [root.id]: childStatus
            ? [
                {
                  id: "motion-work",
                  kind: "task",
                  title: "完成 Lumo 项目验收",
                  sessionId: "motion-child",
                  taskId: "motion-work",
                  agentId: "codex",
                  status: childStatus,
                },
              ]
            : [],
        },
      });
      window.petFrames ||= new Map();
      const sessions = useHub.getState().sessions;
      const receipts = useLumoReceipts.getState().byParent;
      await window.sendPetStatus(
        petStatus(sessions, root.id, Date.now(), {
          frames: window.petFrames,
          work: (id) => lumoWork(id, sessions, [], receipts[id]),
        }),
      );
    },
    { parentStatus, childStatus, queuePaused },
  );
const motion = (state) => pet.locator(`.pet-render-surface[data-state="${state}"]`).waitFor();
try {
  await page.addInitScript(() => {
    localStorage.setItem("lumo.onboarding.v1", "seen");
    localStorage.setItem("lumo.telemetry", "false");
  });
  await pet.goto(new URL("?pet=1", url).href);
  await pet.waitForFunction(() => window.petQA.ready());
  await page.goto(url);
  await page.getByRole("button", { name: "Lumo 统一管家", exact: true }).click();
  await page.evaluate(async () => {
    const { useHub } = window.motionQA;
    const hub = useHub.getState(),
      parent = hub.sessions.find((s) => s.kind === "lumo"),
      now = Date.now();
    const messages = [
      {
        id: "motion-user",
        role: "user",
        name: "你",
        time: now,
        blocks: [
          { id: "user-text", type: "text", text: "完成 Lumo 项目的修复，验证后告诉我结果。" },
        ],
      },
      {
        id: "motion-reply",
        role: "assistant",
        name: "Lumo",
        runId: "motion-run",
        status: "completed",
        time: now,
        blocks: [
          { id: "reply-text", type: "text", text: "已安排项目任务，我会持续跟进并核对执行结果。" },
        ],
      },
    ];
    hub.update({
      notice: "",
      activeSession: parent.id,
      workspaces: [{ id: "motion-project", name: "Lumo 验收项目", path: "/qa/lumo" }],
      sessions: [
        { ...parent, messages, status: "completed" },
        {
          ...parent,
          id: "motion-child",
          kind: undefined,
          name: "完成 Lumo 项目验收",
          workspaceId: "motion-project",
          inboxId: "motion-work",
          status: "thinking",
          messages: [{ ...messages[1], id: "child-reply", name: "Codex" }],
          lumoDelegation: { parentSessionId: parent.id, sourceRunId: "motion-run", kind: "task" },
        },
      ],
    });
  });
  await update("thinking", "completed");
  await motion("thinking");
  const character = pet.locator(".pet-render-surface .companion-canvas");
  await character.locator("canvas, img").waitFor();
  await page
    .getByRole("button", { name: "查看任务与产物" })
    .count()
    .then(async (count) => {
      if (count === 1) await page.getByRole("button", { name: "查看任务与产物" }).click();
    });
  assert.equal(
    await page.locator(".lumo-entry img, .lumo-presence, .workbench .companion-canvas").count(),
    0,
  );
  await capture("main-window", page);
  pass("管家主窗口只展示工作状态和任务入口");

  await pet.bringToFront();
  await capture("arranging");
  await update("completed", "running");
  await motion("running");
  const frame = async () => PNG.sync.read(await character.screenshot()).data;
  const workingFrame = await frame();
  await pet.waitForTimeout(260);
  assert.notDeepEqual(await frame(), workingFrame);
  await capture("working");
  pass("独立窗口随管家思考和子任务执行改变姿势");

  for (const state of ["queued", "approval", "paused", "stopping"]) {
    await update("completed", state, state === "paused");
    await motion(state);
  }
  await update("completed", "approval");
  await capture("approval");
  pass("排队、待确认、暂停和停止分别对应真实状态");

  await update("completed", "running");
  await motion("running");
  await update("thinking", "failed");
  await motion("thinking");
  await update("completed", "failed");
  await motion("error");
  await capture("failure");
  await motion("idle");
  pass("失败结果经管家汇总后显示异常动作并恢复待命");

  await update("completed", "running");
  await motion("running");
  await update("completed", "completed");
  await motion("completed");
  await capture("completion");
  await motion("idle");
  await update("completed", "completed");
  await motion("idle");
  pass("成功动作只播放一次，重复回执保持待命");

  await update("completed", "running");
  await motion("running");
  await update("completed", "completed");
  await motion("completed");
  await update("completed", "approval");
  await motion("approval");
  await pet.waitForTimeout(2800);
  await motion("approval");
  pass("新授权活动立即打断完成动作");

  await pet.emulateMedia({ reducedMotion: "reduce" });
  await update("completed", "running");
  await motion("running");
  await pet.waitForTimeout(320);
  const reducedFrame = await frame();
  await pet.waitForTimeout(300);
  assert.deepEqual(await frame(), reducedFrame);
  await capture("reduced-motion");
  pass("系统减少动态效果时保留实时状态和静止姿势");

  evidence.webgl = (await character.locator("canvas").count()) === 1;
  assert.equal(evidence.webgl, !forceFallback);
  if (forceFallback)
    assert(await character.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0));
  assert.deepEqual(errors, []);
  evidence.passed = true;
} catch (error) {
  evidence.error = String(error);
  await capture("motion-failure");
  throw error;
} finally {
  await writeFile(join(output, "motion-result.json"), JSON.stringify(evidence, null, 2));
  await context.close();
  await pet.video()?.saveAs(join(output, "lumo-actions.webm"));
  await browser.close();
  await server.close();
  await rm(scratch, { recursive: true, force: true });
}
