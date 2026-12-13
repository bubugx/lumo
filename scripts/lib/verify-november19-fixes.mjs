import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
export async function verifyBottomButton(page) {
  const button = page.getByRole("button", { name: "滚动到最新消息", exact: true });
  const area = page.locator(".conversation-scroll");
  const setMessages = async (count) =>
    page.evaluate((count) => {
      const h = window.__qa.hub;
      h.setState({
        sessions: h.getState().sessions.map((s) => ({
          ...s,
          status: "completed",
          messages: Array.from({ length: count }, (_, i) => ({
            id: "bottom-" + i,
            role: "user",
            name: "你",
            time: i,
            blocks: [
              {
                id: "text-" + i,
                type: "text",
                text:
                  count === 1 ? "一条短消息" : "历史消息 " + i + "\n完整保留消息正文。".repeat(12),
              },
            ],
          })),
        })),
      });
    }, count);
  await setMessages(0);
  await area.hover();
  for (const delta of [-600, 600, -10, 10]) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(80);
    assert.equal(await button.count(), 0, "empty welcome must never show return button");
  }
  await setMessages(1);
  await page.waitForTimeout(150);
  assert(await area.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  for (const delta of [-600, 600]) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(80);
    assert.equal(await button.count(), 0, "short history must not show return button");
  }
  await setMessages(40);
  await page.waitForTimeout(200);
  assert.equal(await button.count(), 0);
  await area.hover();
  await page.mouse.wheel(0, -500);
  await button.waitFor();
  await button.click();
  await page.waitForTimeout(100);
  assert.equal(await button.count(), 0);
  await area.hover();
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(100);
  assert.equal(await button.count(), 0, "wheel at bottom must not show button");
  await page.mouse.wheel(0, -500);
  await button.waitFor();
  await setMessages(1);
  await page.waitForTimeout(200);
  assert.equal(await button.count(), 0, "shrinking history must clear stale button");
  console.log(
    "PASS return button uses actual overflow/distance: empty, short, long, wheel at bottom, click and content shrink",
  );
}
export async function verifyRoleDirectory(page, output) {
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      roles: Array.from({ length: 52 }, (_, i) => ({
        id: "catalog-" + i,
        name: "协作角色 " + i,
        agentId: "codex",
        profileId: "",
        identity: "负责项目协作",
        color: "#777",
      })),
      sessions: h.getState().sessions.map((s) => ({
        ...s,
        mode: "team",
        messages: [],
        roleIds: [],
        teamRun: undefined,
        status: "idle",
      })),
    });
  });
  const trigger = page.getByRole("button", {
    name: "查看角色目录，自动协作，52 个可用角色",
    exact: true,
  });
  await trigger.waitFor();
  assert.equal(await trigger.locator(".role-directory-avatars i").count(), 2);
  await page
    .locator(".composer")
    .screenshot({ path: resolve(output, "role-directory-composer-light.png") });
  await trigger.click();
  const directory = page.getByRole("dialog", { name: "角色目录", exact: true });
  await directory.waitFor();
  assert.equal(await directory.locator(".role-directory-row").count(), 52);
  assert.equal(await directory.getByRole("checkbox").count(), 0);
  await directory.getByRole("textbox", { name: "搜索角色" }).fill("协作角色 12");
  assert.equal(await directory.locator(".role-directory-row").count(), 1);
  assert.equal(await directory.getByRole("button", { name: "编辑角色 协作角色 12" }).count(), 1);
  await page.screenshot({ path: resolve(output, "role-directory-search.png") });
  await page.keyboard.press("Escape");
  await page.evaluate(() =>
    window.__qa.hub.setState({
      sessions: window.__qa.hub.getState().sessions.map((s) => ({ ...s, status: "thinking" })),
    }),
  );
  await trigger.click();
  await directory.waitFor();
  assert.equal(
    await directory.getByRole("button", { name: "编辑角色 协作角色 12" }).isDisabled(),
    true,
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page
    .locator(".composer")
    .screenshot({ path: resolve(output, "role-directory-composer-dark.png") });
  await page.evaluate(() => window.__qa.hub.setState({ sidebarCollapsed: true, tool: null }));
  await page.setViewportSize({ width: 540, height: 844 });
  await trigger.waitFor();
  assert(await trigger.isVisible());
  const bounds = await trigger.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 540);
  assert(
    bounds.height <= 26 && bounds.width <= 130,
    "automatic collaboration chip must stay compact",
  );
  await page.screenshot({ path: resolve(output, "role-directory-narrow.png") });
  assert.deepEqual(await page.evaluate(() => window.__qa.hub.getState().sessions[0].roleIds), []);
  console.log(
    "PASS role directory: automatic dispatch chip, avatars, search, read-only rows, busy browsing, dark and narrow layouts",
  );
}
export async function verifyNovember19Fixes(page, output) {
  const checks = [];
  // Select a directory through the real editor suggestion popup, then type.
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      resources: [
        {
          id: "shared-skill",
          kind: "skill",
          name: "交付技能",
          path: "/qa/library/skills/demo/SKILL.md",
          content: "demo",
          enabled: true,
        },
      ],
      sessions: h
        .getState()
        .sessions.map((s) => ({ ...s, messages: [], agentId: "codex", status: "idle" })),
    });
  });
  const input = page.getByRole("textbox", { name: "任务输入", exact: true });
  await input.click();
  await page.keyboard.type("@");
  await page.getByRole("option").filter({ hasText: "交付技能" }).click();
  await page.keyboard.type(" continue typing with reference");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("inline skill reference remains single during typing without duplicate chips");
  // A folder drag inserts the same inline mention and does not create a second
  // list above the editor. Subsequent typing retains exactly one directory ID.
  await input.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.evaluate(() =>
    window.__qaNativeDrop({
      payload: { type: "drop", paths: ["/qa/a/folder"], position: { x: 600, y: 350 } },
    }),
  );
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="任务输入"] [data-type="mention"]'),
  );
  await input.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" test folder reference");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("folder reference is inline and remains single during repeated keystrokes");
  await input.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("@folder");
  await page.getByRole("option").filter({ hasText: "folder/" }).click();
  await page.keyboard.type(" repeated keystrokes");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("directory selected with @ does not accumulate duplicate references");
  // Model selection survives switching Agent and a browser reload.
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForTimeout(400);
  const picker = page.locator(".model-picker").first();
  await picker.locator("button").first().click();
  await page.getByRole("option").filter({ hasText: "模型 B" }).click();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].nativeModel === "model-b",
  );
  checks.push("Agent switches restore the last chosen model");
  await page.screenshot({ path: resolve(output, "nov19-references-model.png") });
  await page.reload();
  await page.getByRole("textbox", { name: "任务输入", exact: true }).waitFor();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].nativeModel === "model-b",
  );
  checks.push("model preference survives page reload");
  // User-visible removal requires a confirmation and invokes native management.
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      page: "settings",
      resources: [
        {
          id: "mcp-remove",
          kind: "mcp",
          name: "移除测试",
          path: "/qa/library/mcp/remove.json",
          content: '{"mcpServers":{}}',
          enabled: true,
        },
      ],
    });
  });
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "MCP 工具", exact: true })
    .click();
  await page.getByRole("button", { name: "移除 移除测试", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认移除", exact: true }).click();
  await page.waitForFunction(() => window.__calls.some((c) => c.command === "remove_resource"));
  assert.equal(await page.getByRole("button", { name: "移除 移除测试", exact: true }).count(), 0);
  checks.push("MCP resource removal confirmation invokes native removal and removes card");
  await writeFile(
    resolve(output, "nov19-fixes.json"),
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  console.log("NOV19_FIXES", JSON.stringify(checks));
}

export async function verifySnapshotPerformance(page, output) {
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const result = await page.evaluate(async () => {
    const source = {
      version: 1,
      sessions: Array.from({ length: 16 }, (_, i) => ({
        id: "s" + i,
        messages: Array.from({ length: 80 }, (_, j) => ({
          id: "m" + j,
          blocks: [{ type: "tool", text: "原始工具输出 abcdefghijklmnop\n".repeat(500) }],
        })),
      })),
    };
    // Warm the Worker so startup cost is recorded separately from repeated saves.
    const coldStart = performance.now();
    await window.__qa.encodeSnapshot({ warm: true });
    const workerStartupMs = performance.now() - coldStart;
    const started = performance.now();
    const baseline = new TextEncoder().encode(JSON.stringify(source));
    const mainThreadEncodeMs = performance.now() - started;
    const frames = [];
    let recording = true;
    let last = performance.now();
    const frame = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      if (recording) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const workerStart = performance.now();
    const bytes = await window.__qa.encodeSnapshot(source);
    const workerWallMs = performance.now() - workerStart;
    recording = false;
    await new Promise((r) => requestAnimationFrame(r));
    const a = baseline,
      b = new Uint8Array(bytes);
    let equal = a.length === b.length;
    for (let i = 0; equal && i < a.length; i++) if (a[i] !== b[i]) equal = false;
    return {
      cpuRate: 4,
      bytes: bytes.byteLength,
      equal,
      workerStartupMs,
      mainThreadEncodeMs,
      workerWallMs,
      frames,
      maxWorkerFrameMs: Math.max(...frames),
    };
  });
  await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  assert(result.equal, "Worker snapshot must preserve all bytes including Unicode");
  assert(result.frames.length > 2, "UI frames must continue during encoding");
  assert(
    result.maxWorkerFrameMs < result.mainThreadEncodeMs,
    "Worker encoding must reduce UI blocking",
  );
  await writeFile(
    resolve(output, "snapshot-encoding-performance.json"),
    JSON.stringify(result, null, 2),
  );
  console.log("SNAPSHOT_ENCODING_PERFORMANCE", JSON.stringify(result));
}
