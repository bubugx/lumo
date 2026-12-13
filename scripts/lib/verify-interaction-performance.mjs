import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function verifyInteractionPerformance(page, output, phase) {
  await mkdir(output, { recursive: true });
  await page.evaluate(() => {
    const hub = window.__qa.hub,
      base = hub.getState().sessions[0];
    hub.setState({
      sessions: Array.from({ length: 100 }, (_, i) => ({
        ...base,
        id: i ? "perf-" + i : "qa",
        name: "性能会话 " + i,
        messages: [],
      })),
      activeSession: "qa",
    });
  });
  await page.waitForTimeout(600);
  const instrumented = await page.evaluate(() => ({ ...window.__perfRenders }));
  assert(
    instrumented.App > 0 && instrumented.Conversation > 0,
    "render instrumentation must observe the mounted shell and composer",
  );
  const background = await page.evaluate(async () => {
    window.__perfRenders = {};
    for (let i = 0; i < 20; i++) {
      window.__qa.hub.setState({ hostEventCursor: 1000 + i });
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { ...window.__perfRenders };
  });
  const streaming = await page.evaluate(async () => {
    const hub = window.__qa.hub;
    // Three busy background sessions stream tokens while the current draft is edited.
    hub.setState({
      sessions: hub.getState().sessions.map((s, i) =>
        i > 0 && i < 4
          ? {
              ...s,
              status: "thinking",
              messages: [
                {
                  id: "stream-" + i,
                  role: "assistant",
                  name: "Agent",
                  runId: "run-" + i,
                  status: "thinking",
                  time: 1,
                  blocks: [{ id: "block-" + i, type: "text", text: "后台任务" }],
                },
              ],
            }
          : s,
      ),
    });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.__perfRenders = {};
    const timings = [];
    for (let i = 0; i < 30; i++) {
      const started = performance.now();
      hub.setState({
        sessions: hub.getState().sessions.map((s, j) =>
          j > 0 && j < 4
            ? {
                ...s,
                messages: s.messages.map((m) => ({
                  ...m,
                  blocks: m.blocks.map((b) => ({ ...b, text: b.text + " token" })),
                })),
              }
            : s,
        ),
      });
      await new Promise((r) => requestAnimationFrame(r));
      timings.push(performance.now() - started);
    }
    return { renders: { ...window.__perfRenders }, frameMs: timings };
  });
  await page.evaluate(() => {
    window.__backgroundInputStream = setInterval(() => {
      const hub = window.__qa.hub;
      hub.setState({
        sessions: hub.getState().sessions.map((s, j) =>
          j > 0 && j < 4
            ? {
                ...s,
                messages: s.messages.map((m) => ({
                  ...m,
                  blocks: m.blocks.map((b) => ({ ...b, text: b.text + " token" })),
                })),
              }
            : s,
        ),
      });
    }, 20);
  });
  const draft = page.getByRole("textbox", { name: "任务输入", exact: true });
  await draft.click();
  const inputMs = [];
  for (const char of "input-during-three-background-agents") {
    const start = performance.now();
    await page.keyboard.type(char);
    inputMs.push(performance.now() - start);
  }
  assert((await draft.innerText()).includes("input-during-three-background-agents"));
  await page.evaluate(() => clearInterval(window.__backgroundInputStream));
  const inputP95 = [...inputMs].sort((a, b) => a - b)[Math.floor(inputMs.length * 0.95)];
  assert(inputP95 < 250, "input must respond during background streaming: " + inputP95);
  const switches = await page.evaluate(async () => {
    const values = [];
    for (let i = 1; i <= 12; i++) {
      const start = performance.now();
      window.__qa.hub.getState().update({ activeSession: "perf-" + i });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      values.push(performance.now() - start);
    }
    return values;
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "团队角色", exact: true })
    .click();
  await page.getByRole("button", { name: "添加角色", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  const formInstrumented = await page.evaluate(() => ({ ...window.__perfRenders }));
  assert(
    formInstrumented.Roles > 0 && formInstrumented.RoleForm > 0,
    "render instrumentation must observe the mounted role catalog and form",
  );
  const modal = await page.evaluate(async () => {
    window.__perfRenders = {};
    const hub = window.__qa.hub;
    for (let i = 0; i < 20; i++) {
      hub.setState({
        sessions: hub.getState().sessions.map((s, j) => (j ? s : { ...s, updated: i })),
      });
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { ...window.__perfRenders };
  });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("性能验收角色");
  await dialog.getByRole("textbox", { name: "角色身份与能力" }).fill("负责性能验证与测试交付");
  await dialog.locator(".modal-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.screenshot({ path: resolve(output, phase + "-role-dialog.png") });
  await dialog.getByRole("button", { name: "保存角色", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert(
    await page.evaluate(() =>
      window.__qa.hub.getState().roles.some((r) => r.name === "性能验收角色"),
    ),
  );
  const report = {
    phase,
    background,
    streaming,
    inputP95Ms: inputP95,
    inputMs,
    modal,
    switchPaintMs: switches,
    medianSwitchPaintMs: [...switches].sort((a, b) => a - b)[6],
    passed: true,
    checkedAt: new Date().toISOString(),
  };
  if (phase === "after") {
    assert.equal(streaming.renders.App || 0, 0, "background tokens must not render shell");
    assert.equal(
      streaming.renders.Conversation || 0,
      0,
      "background tokens must not render active composer",
    );
    assert.equal(background.App || 0, 0, "background host cursor must not render shell");
    assert.equal(modal.Roles || 0, 0, "streaming unrelated sessions must not render role catalog");
    assert.equal(
      modal.RoleForm || 0,
      0,
      "streaming unrelated sessions must not render role editor",
    );
  }
  await writeFile(resolve(output, phase + ".json"), JSON.stringify(report, null, 2));
  console.log("INTERACTION_PERFORMANCE", JSON.stringify(report));
}
