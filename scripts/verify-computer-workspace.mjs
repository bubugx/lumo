// Production UI and RPCs over real encrypted relay connections; synthetic agent
// and native adapters keep this deterministic and separate from the user's data.
import { build } from "vite";
import { createServer } from "node:http";
import { createApp } from "../apps/server/src/app.ts";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const output = resolve(process.env.LUMO_COMPUTER_OUTPUT || "work/qa/computer-workspace");
const captures = resolve(process.env.LUMO_COMPUTER_CAPTURES || output);
await mkdir(output, { recursive: true });
await mkdir(captures, { recursive: true });
const temp = await mkdtemp(join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-computer-ui-"));
let relay, vite, browser;
const checks = [],
  errors = [];
async function report() {
  assert.deepEqual(errors, []);
  const result = {
    passed: true,
    checkedAt: new Date().toISOString(),
    checks,
    errors,
    evidence: captures,
    limits: [
      "Source agent and native file/task adapters are controlled fixtures; this is not a physical two-computer native execution test.",
    ],
  };
  await writeFile(join(output, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
acceptance: try {
  relay = await createApp({ database: join(temp, "relay.sqlite"), logger: false });
  await relay.listen({ host: "127.0.0.1", port: 0 });
  const relayOrigin = `http://127.0.0.1:${relay.server.address().port}`;
  const hosts = {};
  for (const host of ["B", "C"])
    hosts[host] = {
      pair: (await relay.inject({ method: "POST", url: "/v1/pairings" })).json(),
      key: randomBytes(32).toString("base64"),
    };
  const fixture = await readFile(resolve("scripts/fixtures/computer-workspace-main.tsx"), "utf8");
  const built = join(temp, "build");
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: built, emptyOutDir: true },
    plugins: [
      {
        name: "computer-workspace-isolation",
        enforce: "pre",
        transform(code, id) {
          if (id.split("?")[0].endsWith("/@tauri-apps/api/event.js"))
            return "export const listen=async()=>()=>{};export const once=listen;export const emit=async()=>{};export const emitTo=emit;export const TauriEvent={};";
          if (id.split("?")[0] === resolve("apps/desktop/src/main.tsx"))
            return fixture
              .replaceAll('"../../apps/desktop/', '"../')
              .replaceAll('"../../packages/', '"../../../packages/');
          if (id.split("?")[0] === resolve("apps/desktop/src/lib/bridge.ts"))
            return code.replace(
              "  if (desktop) {",
              "  if ((globalThis as any).__computerNative) return (globalThis as any).__computerNative(command, args);\n  if (desktop) {",
            );
        },
      },
    ],
  });
  vite = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://local").pathname;
    if (pathname === "/qa-config") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ relay: relayOrigin, hosts }));
      return;
    }
    const path = resolve(built, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!path.startsWith(built + "/")) {
      response.writeHead(404).end();
      return;
    }
    try {
      response.setHeader(
        "Content-Type",
        path.endsWith(".js")
          ? "text/javascript"
          : path.endsWith(".css")
            ? "text/css"
            : path.endsWith(".html")
              ? "text/html"
              : "application/octet-stream",
      );
      response.end(await readFile(path));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => vite.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${vite.address().port}`;
  browser = await chromium.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const hostPages = {};
  for (const host of ["B", "C"]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${host}: ${error.message}`));
    await page.goto(url + `?host=${host}`);
    await page.waitForFunction(() => window.__computerQA?.hostReady);
    hostPages[host] = page;
  }
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`A: ${error.message}`));
  page.setDefaultTimeout(15000);
  await page.goto(url);
  await page.waitForFunction(() => window.__computerQA?.ready);
  await page.locator(".app-shell").waitFor();
  const shot = async (name) => {
    if (name !== "remote-task-detail-light") {
      await page.evaluate(() => window.__computerQA.hub.getState().notify(""));
      for (const close of await page.getByRole("button", { name: "关闭提示", exact: true }).all())
        await close.click();
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({
      path: join(captures, name + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  };
  assert.equal(await page.locator(".computer-scope-trigger").count(), 0);
  await shot("single-local-light");
  await page
    .locator(".conversation .composer-area")
    .first()
    .screenshot({ path: join(captures, "local-composer-light.png") });
  checks.push("single computer renders production App without device entry or source bar");
  const localId = await page.evaluate(() => window.__computerQA.hub.getState().activeSession);
  await page.evaluate(() => window.__computerQA.connect("B"));
  await page.waitForFunction(() =>
    window.__computerQA.computers
      .getState()
      .computers.some((computer) => computer.status === "connected"),
  );
  await page.waitForFunction(() =>
    Object.values(window.__computerQA.computers.getState().indexes).some((index) => index.complete),
  );
  assert.equal(
    await page.evaluate(() => window.__computerQA.computers.getState().scopes.sessions),
    "local",
  );
  assert.equal(
    await page.evaluate(() => window.__computerQA.hub.getState().activeSession),
    localId,
  );
  assert.equal(await page.locator(".computer-remote-conversation").count(), 0);
  await shot("multi-local-light");
  checks.push(
    "successful first authorization reveals entry while preserving local scope and open session",
  );
  await page.evaluate(() => window.__computerQA.connect("C"));
  await page.waitForFunction(() => window.__computerQA.computers.getState().computers.length === 2);
  const ids = await page.evaluate(() =>
    Object.fromEntries(
      window.__computerQA.computers
        .getState()
        .computers.map((computer) => [computer.computerId.slice(-1), computer.id]),
    ),
  );
  if (process.argv.includes("--session-results")) {
    const currentName = "当前会话完成验收";
    const backgroundName = "后台会话完成验收";
    const row = (name) => page.locator(".chat-open").filter({ hasText: name }).first();
    const dot = (name) => row(name).locator(".session-completed");

    for (const [owner, scope] of [
      [page, "local"],
      [hostPages.B, ids.B],
    ]) {
      const fallbackName = await owner.evaluate(
        ({ currentName, backgroundName }) => {
          const hub = window.__computerQA.hub.getState();
          const base = hub.sessions[0];
          hub.update({
            sessions: [
              ...hub.sessions,
              ...[
                ["live-result", currentName],
                ["background-result", backgroundName],
              ].map(([id, name]) => ({
                ...base,
                id,
                name,
                created: Date.now(),
                status: "thinking",
                messages: [],
                viewedResultId: undefined,
              })),
            ],
          });
          return base.name;
        },
        { currentName, backgroundName },
      );
      const publish = async () => {
        if (scope !== "local") await owner.evaluate(() => window.__computerQA.push());
      };
      const complete = async (id, text) => {
        await owner.evaluate(
          ({ id, text }) => {
            const hub = window.__computerQA.hub.getState();
            hub.update({
              sessions: hub.sessions.map((session) =>
                session.id === id
                  ? {
                      ...session,
                      status: "completed",
                      messages: [
                        {
                          id: id + "-reply",
                          role: "assistant",
                          time: Date.now(),
                          status: "completed",
                          blocks: [{ id: "answer", type: "text", text }],
                        },
                      ],
                    }
                  : session,
              ),
            });
          },
          { id, text },
        );
        await publish();
      };
      await page.evaluate((scope) => window.__computerQA.setScope("sessions", scope), scope);
      await publish();
      await row(currentName).click();
      const conversation = page.locator('.workbench .conversation[data-session-id="live-result"]');
      await conversation.waitFor();
      if (scope !== "local")
        await page.waitForFunction(
          (id) =>
            window.__computerQA.devices
              .snapshotFor(id)
              ?.snapshot.sessions.some(
                (session) => session.id === "live-result" && session.messageView === "full",
              ),
          scope,
        );
      await complete("live-result", "当前会话的完整结果已显示。");
      await conversation.getByText("当前会话的完整结果已显示。", { exact: true }).waitFor();
      await row(fallbackName).click();
      await complete("background-result", "未打开会话的结果已完成。");
      await dot(backgroundName).waitFor();
      assert.equal(
        await owner.evaluate(
          () =>
            !!window.__computerQA.hub
              .getState()
              .sessions.find((session) => session.id === "live-result").viewedResultId,
        ),
        true,
        `${scope}: result displayed in the current chat must be read after switching away`,
      );
      await publish();
      await dot(currentName).waitFor({ state: "hidden" });
      await row(backgroundName).click();
      await page
        .locator('.workbench .conversation[data-session-id="background-result"]')
        .getByText("未打开会话的结果已完成。", { exact: true })
        .waitFor();
      await owner.waitForFunction(
        () =>
          !!window.__computerQA.hub
            .getState()
            .sessions.find((session) => session.id === "background-result").viewedResultId,
      );
      await publish();
      await dot(backgroundName).waitFor({ state: "hidden" });
      checks.push(
        `${scope === "local" ? "Local" : "Remote"} chat: live results are marked read when visible, background completions stay unread until opened`,
      );
    }
    await report();
    break acceptance;
  }
  if (process.argv.includes("--schedule-cleanup")) {
    await hostPages.B.evaluate(() => {
      const hub = window.__computerQA.hub;
      const state = hub.getState();
      hub.setState({
        schedules: state.schedules.map((task) => ({
          ...task,
          runs: Array.from({ length: 7 }, (_, index) => ({
            id: "cleanup-" + index,
            sessionId: "run-session-" + index,
            started: Date.now() - index * 60_000,
            status: index === 2 ? "approval" : "completed",
          })),
        })),
      });
    });
    await page.evaluate((id) => {
      window.__computerQA.setScope("schedules", id);
      window.__computerQA.hub.getState().update({ page: "schedules" });
    }, ids.B);
    await page.getByRole("button", { name: "查看 B 的每日检查 详情", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "清理执行记录", exact: true });
    const open = () => page.getByRole("button", { name: "清理记录", exact: true }).click();
    const confirm = (count) =>
      dialog.getByRole("button", { name: `清理 ${count} 条记录`, exact: true }).click();
    const sourceRuns = () =>
      hostPages.B.evaluate(() =>
        window.__computerQA.hub.getState().schedules[0].runs.map((run) => run.id),
      );
    const completeRemoteRun = (id, completeOlder = false) =>
      hostPages.B.evaluate(
        ({ id, completeOlder }) => {
          const hub = window.__computerQA.hub;
          hub.setState({
            schedules: hub.getState().schedules.map((task) => ({
              ...task,
              nextRun: task.nextRun + 60_000,
              runs: [
                { id, sessionId: id, started: Date.now(), status: "completed" },
                ...task.runs.map((run) =>
                  completeOlder && run.id === "cleanup-2" ? { ...run, status: "completed" } : run,
                ),
              ],
            })),
          });
        },
        { id, completeOlder },
      );
    await open();
    const checkboxes = dialog.getByRole("checkbox");
    await checkboxes.nth(0).check();
    assert(await checkboxes.nth(2).isDisabled());
    await dialog.getByRole("button", { name: "第 2 页", exact: true }).click();
    await checkboxes.nth(1).check();
    await dialog.getByRole("status").getByText("已选 2 条", { exact: true }).waitFor();
    await completeRemoteRun("new-during-selection");
    await confirm(2);
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await sourceRuns(), [
      "new-during-selection",
      "cleanup-1",
      "cleanup-2",
      "cleanup-3",
      "cleanup-4",
      "cleanup-5",
    ]);
    await open();
    const before = dialog.getByRole("tab", { name: "按位置清理", exact: true });
    await dialog.getByRole("tab", { name: "勾选记录", selected: true }).press("ArrowRight");
    assert.equal(await before.getAttribute("aria-selected"), "true");
    assert(await before.evaluate((tab) => tab === document.activeElement));
    await dialog.getByRole("radio").nth(1).check();
    await completeRemoteRun("new-during-range", true);
    await shot("remote-schedule-cleanup");
    await confirm(3);
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await sourceRuns(), [
      "new-during-range",
      "new-during-selection",
      "cleanup-1",
      "cleanup-2",
    ]);
    checks.push(
      "Remote cleanup preserves the reviewed selection across pages and by boundary when new runs finish, including when an older protected run finishes after selection.",
    );

    await page.evaluate(() => {
      const hub = window.__computerQA.hub;
      const [task] = hub.getState().schedules;
      const runs = Array.from({ length: 1158 }, (_, index) => ({
        id: "local-cleanup-" + index,
        sessionId: "local-session-" + index,
        started: Date.now() - (index + 1) * 60_000,
        status: "completed",
      }));
      hub.setState({
        schedules: [{ ...task, id: "local-cleanup", name: "本机清理测试", enabled: false, runs }],
      });
      window.__computerQA.setScope("schedules", "local");
    });
    await page.getByRole("button", { name: "查看 本机清理测试 详情", exact: true }).click();
    await open();
    await before.click();
    await dialog.getByRole("button", { name: "第 2 页", exact: true }).click();
    await dialog.getByRole("radio").first().check();
    await page.evaluate(() => {
      const hub = window.__computerQA.hub;
      const [task] = hub.getState().schedules;
      const newRun = {
        id: "local-new",
        sessionId: "local-new",
        started: Date.now(),
        status: "completed",
      };
      hub.setState({ schedules: [{ ...task, runs: [newRun, ...task.runs] }] });
    });
    await confirm(1152);
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(
      await page.evaluate(() =>
        window.__computerQA.hub.getState().schedules[0].runs.map((run) => run.id),
      ),
      ["local-new", ...Array.from({ length: 6 }, (_, index) => "local-cleanup-" + index)],
    );
    checks.push(
      "Local cleanup deletes 1,152 reviewed records and preserves the boundary and new run.",
    );
    await report();
    break acceptance;
  }
  const verifyFullMessage = async () => {
    const host = hostPages.B;
    const shortenPreview = async (role, length, olderCount = 0) => {
      const shorter = await host.evaluate(
        ({ role, length, olderCount }) =>
          window.__computerQA.pushShorterPreview(role, length, olderCount),
        { role, length, olderCount },
      );
      await page.waitForFunction(
        ({ deviceId, id, text }) =>
          window.__computerQA.devices
            .snapshotFor(deviceId)
            ?.snapshot.sessions.find((session) => session.id === "long-session")
            ?.messages.find((message) => message.id === id)?.blocks?.[0]?.text === text,
        { deviceId: ids.B, ...shorter },
      );
    };
    await page.evaluate((id) => window.__computerQA.open(id, "long-session"), ids.B);
    const remote = page.locator('.computer-remote-conversation[data-session-id="long-session"]');
    const user = remote.locator("article.message.user");
    const lastItem = user.locator(".markdown ol > li").last();
    const loadUser = lastItem.getByRole("button", { name: "加载完整消息", exact: true });
    await loadUser.waitFor();
    assert.equal(await user.getByText("[内容已截取]", { exact: false }).count(), 0);
    assert.equal(await user.locator(".changes-expand").count(), 0);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await loadUser.scrollIntoViewIfNeeded();
    await loadUser.click({ button: "right" });
    await page.getByRole("menuitem", { name: "复制消息", exact: true }).press("Enter");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert(copied.includes("保留编号列表") && !copied.includes("加载完整消息"));
    await host.evaluate(() => (window.__computerQA.holdMessage = true));
    await loadUser.press("Enter");
    const loading = lastItem.getByRole("button", { name: "正在加载…", exact: true });
    await loading.waitFor();
    assert.equal(await loading.getAttribute("aria-busy"), "true");
    await host.waitForFunction(() => !!window.__computerQA.releaseMessage);
    await shortenPreview("user", 15990);
    assert.equal(await loading.count(), 1);
    await host.evaluate(() => window.__computerQA.releaseMessage("本次读取中断"));
    await lastItem.getByRole("alert").filter({ hasText: "本次读取中断" }).waitFor();
    await lastItem.getByRole("button", { name: "重试加载完整消息", exact: true }).click();
    await user.getByText("用户完整消息末尾", { exact: true }).waitFor();
    assert.equal(await user.locator(".message-load-full").count(), 0);
    assert.equal(await user.locator(".markdown ol > li").count(), 2);
    checks.push(
      "remote user continuation stays in the final list item during loading, errors and retry",
    );

    const assistant = remote.locator('article.message[data-message-id="reply-long-session"]');
    await assistant
      .locator(".markdown")
      .getByRole("button", { name: "加载完整消息", exact: true })
      .click();
    await assistant.getByText("记录末尾已取回", { exact: false }).waitFor();
    assert.equal(await assistant.locator(".message-load-full").count(), 0);
    const loadedOffsets = () =>
      host.evaluate(() =>
        window.__computerQA.calls
          .filter(
            (call) => call.method === "get_message" && call.args.messageId === "reply-long-session",
          )
          .map((call) => call.args.offset),
      );
    assert.deepEqual(await loadedOffsets(), [0, 32000, 64000]);
    await shortenPreview("assistant", 500, 110);
    await assistant.getByText("记录末尾已取回", { exact: false }).waitFor();
    assert.equal(await assistant.locator(".message-load-full").count(), 0);
    const scroll = remote.locator(".conversation-scroll");
    await scroll.evaluate((element) => element.scrollTo(0, 0));
    await assistant.waitFor({ state: "detached" });
    await scroll.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await assistant.getByText("记录末尾已取回", { exact: false }).waitFor();
    assert.equal(await assistant.locator(".message-load-full").count(), 0);
    assert.deepEqual(await loadedOffsets(), [0, 32000, 64000]);
    checks.push(
      "long source transcript expands in revision-checked pages and stays open after a shorter snapshot and history row remount",
    );
  };
  if (process.argv.includes("--message-preview")) {
    await verifyFullMessage();
    await report();
    break acceptance;
  }
  if (process.argv.includes("--conversation-find")) {
    await page.evaluate(() => window.__computerQA.seedFind());
    const local = page.locator('.workbench .conversation[data-session-id="find-session"]');
    const first = local.locator('[data-message-id="find-message-0"]');
    const last = local.locator('[data-message-id="find-message-1199"]');
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const activeMark = "[data-conversation-find-active]";
    const field = page.getByRole("searchbox", { name: "查找会话消息", exact: true });
    const counter = page.locator(".conversation-find-count");
    const waitCount = (value) => counter.getByText(value, { exact: true }).waitFor();
    const assertInView = async (locator) => {
      await locator.first().waitFor();
      await page.waitForFunction(
        (selector) => {
          const match = document.querySelector(selector);
          const visible = match?.closest(".conversation-scroll")?.getBoundingClientRect();
          const rect = match?.getBoundingClientRect();
          return !!(visible && rect && rect.top >= visible.top && rect.bottom <= visible.bottom);
        },
        await locator.first().evaluate((mark) => {
          const row = mark.closest("[data-message-id]");
          const history = row.closest(".conversation");
          const deviceId = history.dataset.computerId;
          return `.workbench .conversation[data-session-id="${history.dataset.sessionId}"]${deviceId ? `[data-computer-id="${deviceId}"]` : ":not([data-computer-id])"} [data-message-id="${row.dataset.messageId}"] [data-conversation-find-active]`;
        }),
      );
    };
    await last.waitFor();
    assert.equal(await first.count(), 0);
    const editor = local.locator(".tiptap");
    await editor.fill("查找时保留草稿");
    await page.keyboard.press("Control+f");
    await field.waitFor();
    assert(await field.evaluate((node) => node === document.activeElement));
    const searchWorker = page.waitForEvent("worker", {
      predicate: (worker) => worker.url().includes("conversation-find.worker"),
    });
    await field.fill("会话词条");
    await searchWorker;
    await waitCount("1 / 3");
    await assertInView(first.locator(activeMark));
    assert.equal(await first.locator(activeMark).count(), 2);
    assert((await local.locator("article.message").count()) < 120);
    await field.press("Enter");
    await waitCount("2 / 3");
    await assertInView(last.locator(activeMark));
    await field.press("Enter");
    await waitCount("3 / 3");
    assert.equal(
      await last.locator(activeMark).evaluate((mark) => mark.previousSibling?.textContent),
      "。还有一个",
    );
    await field.press("Enter");
    await waitCount("1 / 3");
    await assertInView(first.locator(activeMark));
    await shot("local-conversation-find");
    await page.getByRole("button", { name: "上一个匹配", exact: true }).click();
    await waitCount("3 / 3");
    await assertInView(last.locator(activeMark));
    await field.fill("不存在词条");
    await waitCount("无匹配");
    assert.equal(await local.locator("mark.conversation-find-match").count(), 0);
    await field.press("Escape");
    await field.waitFor({ state: "detached" });
    assert.equal(await editor.innerText(), "查找时保留草稿");
    assert(await editor.evaluate((node) => node === document.activeElement));
    if (mac) {
      await page.keyboard.press("Meta+f");
      await field.waitFor();
      await field.press("Escape");
      await field.waitFor({ state: "detached" });
    }
    checks.push(
      "local find searches 1,200 virtualized messages, highlights across Markdown and wraps in both directions",
    );

    await page.evaluate(() => window.__computerQA.hub.getState().update({ page: "settings" }));
    await page.getByRole("button", { name: "键盘快捷键", exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索快捷键", exact: true }).fill("查找消息");
    await page.getByRole("button", { name: /^编辑在当前会话查找消息快捷键/ }).click();
    const dialog = page.getByRole("dialog", { name: /编辑快捷键/ });
    await dialog.waitFor();
    await page.keyboard.press(mac ? "Meta+k" : "Control+k");
    await dialog.getByRole("alert").filter({ hasText: "全局搜索" }).waitFor();
    await page.keyboard.press("Control+Alt+f");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem("lumo.shortcuts")).findMessage),
      "Ctrl+Alt+F",
    );
    await page.getByRole("button", { name: "返回聊天", exact: true }).click();
    await editor.focus();
    await page.keyboard.press("Control+Alt+f");
    await field.waitFor();
    await field.press("Escape");
    checks.push("find shortcut can be reassigned in settings with conflict detection");

    await hostPages.B.evaluate(() => window.__computerQA.seedFind());
    await page.evaluate((id) => window.__computerQA.open(id, "find-session"), ids.B);
    const remote = page.locator('.computer-remote-conversation[data-session-id="find-session"]');
    await remote
      .getByText("最后一条消息里的会话词条。还有一个会话词条。", { exact: true })
      .waitFor();
    await remote.getByRole("textbox", { name: "发给 工作电脑 B 的消息" }).focus();
    await page.keyboard.press("Control+Alt+f");
    await field.fill("跨机隐藏词");
    await waitCount("1 / 1");
    await assertInView(remote.locator('[data-message-id="find-message-10"]').locator(activeMark));
    assert(
      await hostPages.B.evaluate(() =>
        window.__computerQA.calls.some(
          (call) => call.method === "message_history" && call.args.sessionId === "find-session",
        ),
      ),
    );
    const reads = () =>
      hostPages.B.evaluate(() =>
        window.__computerQA.calls
          .filter(
            (call) => call.method === "get_message" && call.args.messageId === "find-message-10",
          )
          .map((call) => call.args.offset),
      );
    assert.deepEqual(await reads(), [0, 32000, 64000]);
    await field.fill("会话词条");
    await waitCount("1 / 4");
    await field.press("Enter");
    await waitCount("2 / 4");
    await assertInView(remote.locator('[data-message-id="find-message-10"]').locator(activeMark));
    assert.deepEqual(await reads(), [0, 32000, 64000]);
    await shot("remote-conversation-find");
    checks.push(
      "remote find pages backwards, reveals truncated text, and reuses the same three reads when revisiting a deep hit",
    );
    await report();
    break acceptance;
  }
  if (process.argv.includes("--remote-send-feedback")) {
    const host = hostPages.B;
    await host.evaluate(() => {
      window.__computerQA.holdSend = true;
    });
    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
    const remote = page.locator(".workbench .computer-remote-conversation");
    const editor = remote.getByRole("textbox", { name: "发给 工作电脑 B 的消息" });
    const send = remote.getByRole("button", { name: "发送任务", exact: true });
    const sending = remote.locator('.send-button[aria-busy="true"]');
    const notice = remote.locator(".computer-connection-notice").filter({
      hasText: "原消息的发送结果待核对。",
    });
    const checkSending = async () => {
      await host.waitForFunction(() => typeof window.__computerQA.releaseSend === "function");
      await sending.waitFor();
      assert(await sending.isDisabled());
      assert.equal(await notice.count(), 0);
    };
    await editor.fill("核对远程发送提示");
    await send.click();
    await checkSending();
    await host.evaluate(() => window.__computerQA.releaseSend());
    await remote.getByText("已在 B 收到：核对远程发送提示", { exact: true }).waitFor();
    await sending.waitFor({ state: "hidden" });
    assert.equal(await notice.count(), 0);
    checks.push(
      "delayed remote send shows only the composer spinner until the destination replies",
    );

    await editor.fill("核对远程重试提示");
    await send.click();
    await checkSending();
    await host.evaluate(() => window.__computerQA.releaseSend("模拟回执失败"));
    await notice.waitFor();
    await sending.waitFor({ state: "hidden" });
    assert.equal(await editor.innerText(), "核对远程重试提示");
    await remote.getByRole("button", { name: "核对原操作" }).click();
    await remote.getByRole("button", { name: "重试原消息" }).click();
    await checkSending();
    await host.evaluate(() => window.__computerQA.releaseSend());
    await remote.getByText("已在 B 收到：核对远程重试提示", { exact: true }).waitFor();
    await sending.waitFor({ state: "hidden" });
    assert.equal(await notice.count(), 0);
    const attempts = await host.evaluate(() =>
      window.__computerQA.calls
        .filter((call) => call.method === "send_message" && call.args.text === "核对远程重试提示")
        .map((call) => call.args.clientMessageId),
    );
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0], attempts[1]);
    checks.push(
      "failed send keeps recovery actions and retry uses the same ID with only the spinner",
    );
    await report();
    break acceptance;
  }
  if (process.argv.includes("--conversation-parity")) {
    await page.evaluate(() => window.__computerQA.seedParity());
    await hostPages.B.evaluate(() => window.__computerQA.seedParity());
    await hostPages.B.evaluate(() => window.__computerQA.push());
    const local = page.locator('.workbench .conversation[data-session-id="parity-session"]');
    const latest = "会话历史第 96 条";
    const scrollToBottom = async (conversation) => {
      await conversation.getByText(latest, { exact: true }).waitFor();
      assert.equal(await conversation.locator(".message-history").count(), 1);
      await conversation.locator(".conversation-scroll").hover();
      await page.mouse.wheel(0, -570);
      const bottom = conversation.getByRole("button", { name: "滚动到最新消息", exact: true });
      await bottom.waitFor();
      await bottom.click();
      await bottom.waitFor({ state: "hidden" });
      await conversation.getByText(latest, { exact: true }).waitFor();
    };
    await scrollToBottom(local);
    assert((await local.locator("article.message").count()) < 96);
    const chooseSkill = async (conversation) => {
      await conversation.getByRole("button", { name: "添加内容", exact: true }).click();
      await page.getByRole("menuitem", { name: "添加 Skill", exact: true }).click();
      const choice = page.getByRole("menuitemcheckbox", { name: "项目核对 Skill" });
      await choice.waitFor();
      assert.equal(await page.getByText("另一个项目的 Skill", { exact: true }).count(), 0);
      await choice.click();
      await page.keyboard.press("Escape");
      await conversation.locator(".composer-contexts").getByText("项目核对 Skill").waitFor();
    };
    await chooseSkill(local);
    await shot("local-shared-conversation");
    await page.evaluate((id) => window.__computerQA.open(id, "parity-session"), ids.B);
    const remote = page.locator(".workbench .computer-remote-conversation");
    await scrollToBottom(remote);
    const timeline = remote.locator(".conversation-scroll");
    const historyLoading = remote.getByRole("status", { name: "正在加载历史消息" });
    assert.equal(await remote.getByRole("button", { name: "加载更早的消息" }).count(), 0);
    await hostPages.B.evaluate(() => {
      window.__computerQA.holdHistory = true;
    });
    const historyRequests = () =>
      hostPages.B.evaluate(() =>
        window.__computerQA.calls
          .filter((call) => call.method === "message_history")
          .map((call) => call.args.before),
      );
    const anchorOffset = (id) =>
      timeline.evaluate(
        (viewport, id) =>
          viewport.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top,
        id,
      );
    const cursors = [];
    for (const oldest of [72, 47, 22]) {
      const cursor = `parity-message-${oldest}`;
      cursors.push(cursor);
      await timeline.hover();
      await page.mouse.wheel(0, -12000);
      await historyLoading.waitFor();
      const loadingBox = await historyLoading.locator("svg").boundingBox();
      const viewportBox = await timeline.boundingBox();
      assert.ok(
        Math.abs(loadingBox.x + loadingBox.width / 2 - viewportBox.x - viewportBox.width / 2) < 2,
        "the history indicator is centered",
      );
      assert.ok(loadingBox.y >= viewportBox.y && loadingBox.y - viewportBox.y < 12);
      await remote.locator(`[data-message-id="${cursor}"]`).waitFor();
      const before = await anchorOffset(cursor);
      await page.mouse.wheel(0, -600);
      assert.deepEqual(await historyRequests(), cursors);
      await hostPages.B.evaluate(() => window.__computerQA.releaseHistory());
      await historyLoading.waitFor({ state: "hidden" });
      await timeline.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const after = await anchorOffset(cursor);
      assert.ok(Math.abs(after - before) <= 2, `anchor moved: ${cursor}, ${before} → ${after}`);
      assert.ok((await timeline.evaluate((node) => node.scrollTop)) > 0);
    }
    await timeline.hover();
    await page.mouse.wheel(0, -12000);
    await remote.getByText("会话历史第 1 条", { exact: true }).waitFor();
    await timeline.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.deepEqual(await historyRequests(), cursors);
    assert.equal(await historyLoading.count(), 0);
    const backToLatest = remote.getByRole("button", { name: "滚动到最新消息", exact: true });
    await backToLatest.click();
    await remote.getByText(latest, { exact: true }).waitFor();
    assert((await remote.locator("article.message").count()) < 96);
    checks.push(
      "remote history loads at the top, shows a centered indicator, preserves the visible row across three pages, and stops at the first message",
      "local and remote use the virtual history and scroll-to-latest after relay pagination",
    );
    const changes = remote.getByRole("region", { name: "本次文件变更" });
    await changes.getByText("已编辑 65 个文件", { exact: true }).waitFor();
    assert.equal(await changes.locator(".message-change-row").count(), 3);
    await changes.getByRole("button", { name: "再显示 62 个文件", exact: true }).click();
    await changes.locator('.message-change-row[title="source-60.txt"]').waitFor();
    await changes.getByRole("button", { name: "加载更多变更", exact: true }).click();
    const changedFile = changes.locator('.message-change-row[title="source-65.txt"]');
    await changedFile.click({ button: "right" });
    await page.getByRole("menuitem", { name: "将文件添加到会话", exact: true }).click();
    const draftFile = remote.getByRole("button", { name: "移除附件 source-65.txt", exact: true });
    await draftFile.waitFor();
    await hostPages.B.waitForFunction(() =>
      window.__computerQA.calls.some(
        ({ command, args }) =>
          command === "read_preview_page" && args.path === "source-65.txt" && args.text === false,
      ),
    );
    await draftFile.click();
    await changes.getByRole("button", { name: "收起文件", exact: true }).click();
    assert.equal(await changedFile.count(), 0);
    checks.push(
      "the shared change summary expands both source-authorized pages, attaches a changed file to the remote draft, and collapses again",
    );
    await chooseSkill(remote);
    await hostPages.B.waitForFunction(() =>
      window.__computerQA.hub
        .getState()
        .sessions.find((session) => session.id === "parity-session")
        ?.contextIds?.includes("project-skill"),
    );
    await assert.rejects(
      page.evaluate(
        (id) =>
          window.__computerQA.devices.requestToDevice(id, "set_session_context", {
            sessionId: "parity-session",
            contextIds: ["outside-skill"],
          }),
        ids.B,
      ),
      /会话资源已变化/,
    );
    await shot("remote-shared-conversation");
    await remote.getByRole("textbox", { name: "发给 工作电脑 B 的消息" }).fill("远程资源跟进");
    await remote.getByRole("button", { name: "发送任务", exact: true }).click();
    await remote.getByText("已在 B 收到：远程资源跟进", { exact: true }).waitFor();
    assert.deepEqual(
      await hostPages.B.evaluate(
        () =>
          window.__computerQA.calls.findLast((call) => call.command === "send_fixture").contextIds,
      ),
      ["project-skill"],
    );
    await remote.getByTitle("移除引用 项目核对 Skill").click();
    await remote.locator(".composer-contexts").waitFor({ state: "hidden" });
    assert.deepEqual(
      await hostPages.B.evaluate(
        () =>
          window.__computerQA.hub
            .getState()
            .sessions.find((session) => session.id === "parity-session").contextIds,
      ),
      [],
    );
    checks.push("shared resource picker sends source-owned context and rejects out-of-project IDs");
    await report();
    break acceptance;
  }
  if (process.argv.includes("--model-reasoning")) {
    const account = "00000000-0000-4000-8000-000000000001";
    await hostPages.B.evaluate((account) => {
      const hub = window.__computerQA.hub;
      hub.setState({
        sessions: hub.getState().sessions.map((session) =>
          session.id === "same-session"
            ? {
                ...session,
                providerInstanceId: account,
                nativeModel: "source-model",
                nativeIds: { fixture: "existing-thread" },
                directory: "/qa/B/worktree",
              }
            : session,
        ),
      });
    }, account);
    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
    const remote = page.locator(".computer-remote-conversation .composer");
    const depthButton = remote.getByRole("button", { name: "选择思考深度", exact: true });
    const slider = page.getByRole("slider", { name: "思考深度", exact: true });
    const sourceSession = () =>
      hostPages.B.evaluate(() => {
        const session = window.__computerQA.hub
          .getState()
          .sessions.find((session) => session.id === "same-session");
        return {
          effort: session.reasoningEffort,
          model: session.nativeModel,
          account: session.providerInstanceId,
          nativeIds: session.nativeIds,
        };
      });
    await depthButton.click();
    await slider.waitFor();
    assert.equal(await slider.getAttribute("max"), "2");
    const rail = await slider.boundingBox();
    await page.mouse.move(rail.x + 8, rail.y + rail.height / 2);
    await page.mouse.down();
    await page.mouse.move(rail.x + rail.width - 8, rail.y + rail.height / 2, { steps: 10 });
    assert.equal((await sourceSession()).effort, undefined);
    await page.mouse.up();
    await depthButton.getByText("Ultra", { exact: true }).waitFor();
    assert.deepEqual(await sourceSession(), {
      effort: "ultra",
      model: "source-model",
      account,
      nativeIds: { fixture: "existing-thread" },
    });
    checks.push(
      "drag saves the advertised depth on B while preserving its model, account and thread",
    );
    await depthButton.click();
    await shot("remote-reasoning-depth-light");
    await page.getByRole("button", { name: "恢复默认思考深度", exact: true }).click();
    await depthButton.getByText("思考 · 自动", { exact: true }).waitFor();
    assert.equal((await sourceSession()).effort, undefined);
    assert.equal((await sourceSession()).model, "source-model");
    checks.push("reset clears the remote override and retains the selected model");
    await depthButton.click();
    await slider.press("End");
    await depthButton.getByText("Ultra", { exact: true }).waitFor();
    await depthButton.click();
    await page.getByRole("button", { name: "切换模型", exact: true }).click();
    await page.getByRole("option", { name: "B 的备用模型", exact: true }).click();
    await depthButton.getByText("思考 · 自动", { exact: true }).waitFor();
    assert.deepEqual(await sourceSession(), {
      effort: undefined,
      model: "alternate-model",
      account,
      nativeIds: {},
    });
    await depthButton.click();
    assert.equal(await slider.getAttribute("max"), "1");
    await slider.press("Home");
    await depthButton.getByText("思考 · 低", { exact: true }).waitFor();
    assert.equal((await sourceSession()).effort, "low");
    checks.push(
      "switching models resets the old depth and keyboard input uses the new model's choices",
    );
    await page
      .getByRole("textbox", { name: "发给 工作电脑 B 的消息", exact: true })
      .fill("验收远程思考深度");
    await remote.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.getByText("已在 B 收到：验收远程思考深度", { exact: true }).waitFor();
    assert.equal(
      await hostPages.B.evaluate(
        () =>
          window.__computerQA.calls.findLast((call) => call.command === "send_fixture")
            .reasoningEffort,
      ),
      "low",
    );
    await page.evaluate((id) => window.__computerQA.open(id, "", "same-project"), ids.B);
    await remote.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await depthButton.click();
    await slider.press("End");
    await depthButton.getByText("Ultra", { exact: true }).waitFor();
    await page
      .getByRole("textbox", { name: "发给 工作电脑 B 的消息", exact: true })
      .fill("验收新远程会话的思考深度");
    await remote.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.getByText("已在 B 收到：验收新远程会话的思考深度", { exact: true }).waitFor();
    const draftSend = await hostPages.B.evaluate(() =>
      window.__computerQA.calls.findLast((call) => call.command === "send_fixture"),
    );
    assert.notEqual(draftSend.sessionId, "same-session");
    assert.equal(draftSend.reasoningEffort, "ultra");
    checks.push("follow-up and new-conversation sends use the depth saved on the destination");
    await report();
    break acceptance;
  }
  if (process.argv.includes("--queue-permission")) {
    await page.evaluate((id) => window.__computerQA.open(id, "approval"), ids.B);
    await page.getByText("请选择下一步", { exact: true }).waitFor();
    const permission = page.locator(".computer-remote-conversation .permission-trigger");
    await permission.click();
    await page.getByText(/运行中的 Agent 沙箱权限从下一轮任务生效/).waitFor();
    await page.getByRole("button", { name: /^自动审批/ }).click();
    await page.getByRole("button", { name: "权限审批：自动审批", exact: true }).waitFor();
    const sourcePermission = (host) =>
      host.evaluate(() => {
        const state = window.__computerQA.hub.getState();
        return {
          permission: state.sessions.find((session) => session.id === "approval").permissionMode,
          defaultPermission: state.defaultPermissionMode,
        };
      });
    const [sourceB, sourceC] = await Promise.all([
      sourcePermission(hostPages.B),
      sourcePermission(hostPages.C),
    ]);
    assert.equal(sourceB.permission, "auto");
    assert.equal(sourceC.permission, "ask");
    assert.equal(sourceB.defaultPermission, sourceC.defaultPermission);
    await shot("remote-approval-permission-light");
    await permission.click();
    await page.getByRole("button", { name: /^请求批准/ }).click();
    await page.getByRole("button", { name: "权限审批：请求批准", exact: true }).waitFor();
    assert.equal((await sourcePermission(hostPages.B)).permission, "ask");
    checks.push(
      "a running source conversation changes permission in both directions over the relay",
    );

    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
    const remoteMain = page.locator(".workbench .computer-remote-conversation");
    const excerpt = "已完成 B 的检查";
    const paragraph = remoteMain
      .locator('article[data-message-id="reply-same-session"] p')
      .filter({ hasText: excerpt });
    const selectExcerpt = async () => {
      await paragraph.scrollIntoViewIfNeeded();
      const ends = await paragraph.evaluate((element, length) => {
        const range = document.createRange();
        const node = element.firstChild;
        range.setStart(node, 0);
        range.setEnd(node, length);
        const rect = range.getBoundingClientRect();
        return { left: rect.left + 1, right: rect.right - 1, y: rect.top + rect.height / 2 };
      }, excerpt.length);
      await page.mouse.move(ends.left, ends.y);
      await page.mouse.down();
      await page.mouse.move(ends.right, ends.y, { steps: 12 });
      await page.mouse.up();
      await page.getByRole("group", { name: "引用所选对话" }).waitFor();
      assert.equal(await page.evaluate(() => getSelection().toString()), excerpt);
    };
    const mainEditor = remoteMain.locator('[contenteditable="true"]');
    const mainDraft = remoteMain.locator(".composer-area");
    await mainEditor.fill("请根据这段内容继续");
    await selectExcerpt();
    await shot("remote-selection-toolbar");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("group", { name: "引用所选对话" }).count(), 0);
    await selectExcerpt();
    await page.getByRole("button", { name: "添加到对话", exact: true }).click();
    assert.equal(await mainEditor.innerText(), "请根据这段内容继续");
    await mainDraft.getByRole("button", { name: `移除引用 ${excerpt}` }).click();
    assert.equal(await mainDraft.getByRole("group", { name: "引用", exact: true }).count(), 0);
    await selectExcerpt();
    await page.getByRole("button", { name: "添加到对话", exact: true }).click();
    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.C);
    await remoteMain.getByText(/已完成 C 的检查/).waitFor();
    assert.equal(await mainDraft.getByText(excerpt, { exact: true }).count(), 0);
    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
    await mainDraft.getByText(excerpt, { exact: true }).waitFor();
    assert.equal(await mainEditor.innerText(), "请根据这段内容继续");
    await shot("remote-selection-draft");
    await mainDraft.getByRole("button", { name: "发送任务", exact: true }).click();
    await remoteMain.getByText("已在 B 收到：请根据这段内容继续", { exact: true }).waitFor();
    const sourceMessages = (host, id) =>
      host.evaluate(
        (id) =>
          window.__computerQA.hub.getState().sessions.find((session) => session.id === id).messages,
        id,
      );
    const mainSent = (await sourceMessages(hostPages.B, "same-session")).find((item) =>
      item.blocks.some((block) => block.text === "请根据这段内容继续"),
    );
    assert.equal(mainSent.blocks[1].text, `引用的会话片段（仅供理解本次请求）\n> ${excerpt}`);
    assert.equal(mainSent.blocks[1].textReference.messageId, "reply-same-session");
    assert.equal(mainSent.blocks[1].textReference.source, "核对项目进展");
    await mainDraft
      .getByRole("group", { name: "引用", exact: true })
      .waitFor({ state: "detached" });
    assert.equal(
      await remoteMain.locator("article.message.user").getByText(excerpt, { exact: true }).count(),
      1,
    );
    checks.push(
      "remote mouse selection matches local actions; drafts support Escape, removal and retain quotes only on the same source computer and session",
    );
    checks.push(
      "remote send carries the selected excerpt and source metadata and clears the submitted draft quote after receipt",
    );

    await selectExcerpt();
    await page.getByRole("button", { name: "在侧边聊天中提问", exact: true }).click();
    const side = page
      .getByRole("region", { name: "侧边聊天", exact: true })
      .locator(".computer-remote-conversation");
    const sideDraft = side.locator(".composer-area");
    await sideDraft.getByText(excerpt, { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.closest(".side-chat"));
    assert.equal(await remoteMain.getAttribute("data-session-id"), "same-session");
    const sideId = await side.getAttribute("data-session-id");
    assert.notEqual(sideId, "same-session");
    await shot("remote-selection-side-chat");
    await sideDraft.getByRole("button", { name: "发送任务", exact: true }).click();
    await side.locator("article.message.user").getByText(excerpt, { exact: true }).waitFor();
    assert.equal(
      (await sourceMessages(hostPages.B, sideId))[0].blocks[1].textReference.messageId,
      "reply-same-session",
    );
    assert.equal(await remoteMain.getAttribute("data-session-id"), "same-session");
    checks.push(
      "side chat opens and focuses an independent session on the same execution computer and sends a reference-only message while the original stays open",
    );

    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.C);
    const remoteQueue = page.locator(".computer-remote-conversation .composer-wrap .queue-tray");
    await remoteQueue.getByText("C 的排队正文", { exact: true }).waitFor();
    await page.evaluate(() => {
      const hub = window.__computerQA.hub.getState();
      hub.update({
        sessions: hub.sessions.map((session) =>
          session.id === hub.activeSession
            ? {
                ...session,
                queuedMessages: [
                  {
                    id: "local-queued",
                    role: "user",
                    time: Date.now(),
                    blocks: [{ id: "local-queue-text", type: "text", text: "本机的排队正文" }],
                  },
                ],
              }
            : session,
        ),
      });
    });
    const localQueue = page.locator(".conversation[hidden] .task-tray .queue-tray");
    await localQueue.getByText("本机的排队正文", { exact: true }).waitFor({ state: "attached" });
    const queueStyle = (queue) =>
      queue.evaluate((element) => {
        const frame = getComputedStyle(element.closest(".task-tray") || element);
        const row = getComputedStyle(element.querySelector(".queued-message"));
        const text = getComputedStyle(element.querySelector(".queue-task-text > span"));
        return {
          frame: [
            frame.borderTop,
            frame.borderBottom,
            frame.borderRadius,
            frame.backgroundColor,
            frame.marginLeft,
          ],
          row: [
            row.display,
            row.flexWrap,
            row.alignItems,
            row.borderTop,
            row.borderRadius,
            row.padding,
          ],
          text: [text.whiteSpace, text.textOverflow],
        };
      });
    for (const width of [820, 680]) {
      await page.setViewportSize({ width, height: 780 });
      const [localStyle, remoteStyle] = await Promise.all([
        queueStyle(localQueue),
        queueStyle(remoteQueue),
      ]);
      assert.deepEqual(remoteStyle, localStyle);
      assert.deepEqual(remoteStyle.row.slice(0, 3), ["flex", "nowrap", "center"]);
      assert.deepEqual(remoteStyle.text, ["nowrap", "ellipsis"]);
    }
    await page.setViewportSize({ width: 820, height: 780 });
    await page.evaluate(() => window.__computerQA.computers.setState({ active: undefined }));
    await page.getByText("本机的排队正文", { exact: true }).waitFor();
    await shot("local-pending-queue-light");
    await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.C);
    await remoteQueue.getByText("C 的排队正文", { exact: true }).waitFor();
    await remoteQueue.getByRole("button", { name: /待执行任务/ }).click();
    assert.equal(await remoteQueue.getByRole("article").count(), 0);
    await remoteQueue.getByRole("button", { name: /待执行任务/ }).click();
    await shot("remote-pending-queue-light");
    await remoteQueue.getByRole("button", { name: "编辑任务", exact: true }).click();
    assert.equal(
      await page.getByRole("textbox", { name: "队列任务内容", exact: true }).inputValue(),
      "C 的排队正文",
    );
    await page.keyboard.press("Escape");
    checks.push(
      "remote pending queue matches the local frame and single-line rows at 820px and 680px and can be collapsed or edited",
    );

    await page.evaluate((id) => window.__computerQA.open(id, "approval"), ids.B);
    await permission.waitFor();
    await hostPages.B.evaluate(() => window.__computerQA.socket.close());
    await page
      .getByText(/暂时无法连接/)
      .first()
      .waitFor();
    assert(await permission.isDisabled());
    checks.push("a disconnected source conversation disables permission changes");

    await report();
    break acceptance;
  }
  await page.getByRole("button", { name: "电脑范围：这台电脑", exact: true }).click();
  await page.getByRole("menuitemradio").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement?.textContent === "全部电脑");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__computerQA.computers.getState().scopes.sessions === "all",
  );
  await page.waitForFunction(
    () =>
      Object.values(window.__computerQA.computers.getState().indexes).filter(
        (index) => index.complete,
      ).length === 2,
  );
  await shot("all-computers-light");
  await page.getByRole("button", { name: "电脑范围：全部电脑", exact: true }).click();
  await page.getByRole("menuitem", { name: "管理电脑…", exact: true }).click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[role="tab"]')].some(
      (tab) => tab.textContent === "电脑配对" && tab.getAttribute("aria-selected") === "true",
    ),
  );
  await shot("computer-settings-light");
  await page.evaluate(() => window.__computerQA.hub.getState().update({ page: "workbench" }));
  checks.push("device management shortcut opens the saved computer list directly");

  checks.push("keyboard accessible existing dropdown merges source names with overlapping IDs");
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  const editor = page.getByRole("textbox", { name: "发给 工作电脑 B 的消息" });
  await editor.waitFor();
  await editor.fill("在 B 继续核对");
  await page.getByRole("button", { name: "发送任务", exact: true }).click();
  await page.getByText("已在 B 收到：在 B 继续核对", { exact: true }).waitFor();
  assert(
    await hostPages.B.evaluate(() =>
      window.__computerQA.hub
        .getState()
        .sessions.find((session) => session.id === "same-session")
        .messages.some(
          (message) =>
            message.role === "user" &&
            message.blocks.some((block) => block.text === "在 B 继续核对"),
        ),
    ),
  );
  assert(
    !(await hostPages.C.evaluate(() =>
      window.__computerQA.hub
        .getState()
        .sessions.find((session) => session.id === "same-session")
        .messages.some((message) => message.blocks.some((block) => block.text === "在 B 继续核对")),
    )),
  );
  assert.equal(
    await hostPages.B.evaluate(() => window.__computerQA.hub.getState().activeSession),
    "same-session",
  );
  await shot("remote-reply-light");
  assert.equal((await page.locator(".header-title").textContent()).trim(), "核对项目进展");
  const composerLayout = await page.evaluate(() => {
    const remote = document.querySelector(".computer-remote-conversation .composer");
    const local = document.querySelector(
      ".conversation:not(.computer-remote-conversation) .composer",
    );
    const context = remote.previousElementSibling;
    const style = (element) => {
      const css = getComputedStyle(element);
      return {
        border: css.border,
        radius: css.borderRadius,
        padding: css.padding,
        background: css.backgroundColor,
        shadow: css.boxShadow,
      };
    };
    return {
      remote: style(remote),
      local: style(local),
      outside: context.classList.contains("context-bar"),
      nested: remote.querySelectorAll(".context-bar").length,
      deviceFirst: context.firstElementChild.textContent.trim(),
      modeNext: context.children[1].getAttribute("aria-label"),
      footer: remote.querySelector(".composer-bottom").classList.contains("conversation-toolbar"),
      status:
        remote.textContent.includes("已发送到") || remote.textContent.includes("发送到 工作电脑"),
    };
  });
  assert.deepEqual(composerLayout.remote, composerLayout.local);
  assert.equal(composerLayout.outside, true);
  assert.equal(composerLayout.nested, 0);
  assert.equal(composerLayout.deviceFirst, "工作电脑 B");
  assert.equal(composerLayout.modeNext, "会话模式");
  assert.equal(composerLayout.footer, true);
  assert.equal(composerLayout.status, false);
  await page
    .locator(".computer-remote-conversation .composer-area")
    .screenshot({ path: join(captures, "remote-composer-light.png") });
  checks.push(
    "remote composer preserves local frame and toolbar; device precedes original mode/project context without send-status row",
  );
  await page
    .locator(".computer-remote-conversation .composer")
    .getByRole("button", { name: "选择思考深度", exact: true })
    .click();
  await page.getByRole("button", { name: "切换模型", exact: true }).click();
  await page.getByRole("option", { name: "B 的模型", exact: true }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector(".computer-remote-conversation .model-settings-trigger")
        ?.getAttribute("title") === "B 的模型",
  );
  assert.equal(
    await hostPages.B.evaluate(
      () =>
        window.__computerQA.hub.getState().sessions.find((session) => session.id === "same-session")
          .nativeModel,
    ),
    "source-model",
  );
  checks.push("original model picker component submits model selection to B");
  const environmentTrigger = page.getByRole("button", {
    name: "查看 工作电脑 B 的会话环境",
    exact: true,
  });
  const inspectEnvironment = async (capture) => {
    await environmentTrigger.focus();
    await page.keyboard.press("Enter");
    await page
      .locator(".computer-environment-fields")
      .getByText("/qa/B/project", { exact: true })
      .waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".computer-environment-popover [role=status]"),
    );
    await shot(capture);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".computer-environment-popover"));
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "查看 工作电脑 B 的会话环境",
    );
    assert.equal(
      await environmentTrigger.evaluate((element) => element === document.activeElement),
      true,
    );
  };
  await inspectEnvironment("remote-environment-light");
  checks.push(
    "source environment discloses full source directory, executor, run, sync and permissions with keyboard close/focus restoration",
  );

  checks.push(
    "A reply reaches B original session through encrypted relay and production source dispatcher, C unchanged",
  );
  await verifyFullMessage();
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  const sourceConversation = page.locator(".computer-remote-conversation");
  await sourceConversation.getByRole("link", { name: "查看来源任务", exact: true }).click();
  const sourceTask = page.getByRole("textbox", { name: "任务名称", exact: true });
  await sourceTask.waitFor();
  assert.equal(await sourceTask.inputValue(), "B 的待跟进任务");
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  await sourceConversation.getByRole("link", { name: "查看来源计划", exact: true }).click();
  const sourceSchedule = page.getByRole("textbox", { name: "任务名称", exact: true });
  await sourceSchedule.waitFor();
  assert.equal(await sourceSchedule.inputValue(), "B 的每日检查");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  checks.push("message links open the source computer's task and plan even when IDs match locally");
  await hostPages.B.evaluate(async () => {
    window.__computerQA.omitCapability = "task_defaults_v1";
    await window.__computerQA.push();
  });
  await page.waitForFunction((id) => {
    const snapshot = window.__computerQA.devices.snapshotFor(id)?.snapshot;
    return snapshot?.capabilities && !snapshot.capabilities.includes("task_defaults_v1");
  }, ids.B);
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  await sourceConversation.getByRole("link", { name: "来源任务默认设置", exact: true }).click();
  await page.getByText("来源电脑的版本不支持全局任务默认设置。", { exact: true }).first().waitFor();
  assert(await sourceConversation.isVisible());
  await hostPages.B.evaluate(async () => {
    window.__computerQA.omitCapability = undefined;
    await window.__computerQA.push();
    window.__computerQA.holdSchedule = true;
  });
  await sourceConversation.getByRole("link", { name: "查看来源计划", exact: true }).click();
  await hostPages.B.waitForFunction(() => !!window.__computerQA.releaseSchedule);
  await page.evaluate((id) => window.__computerQA.setScope("schedules", id), ids.C);
  const currentSchedule = page.getByTitle("删除 C 的每日检查", { exact: true });
  await currentSchedule.waitFor();
  assert(await currentSchedule.isDisabled());
  await hostPages.B.evaluate(() => window.__computerQA.releaseSchedule());
  await page.waitForFunction(
    () => !document.querySelector('[title="删除 C 的每日检查"]')?.disabled,
  );
  assert.equal(await sourceSchedule.count(), 0);
  checks.push(
    "old hosts cannot open unsupported defaults and delayed schedule details respect the selected computer",
  );
  await page.evaluate((id) => window.__computerQA.open(id, "approval"), ids.B);
  await page.getByText("请选择下一步", { exact: true }).waitFor();
  await shot("remote-approval-light");
  // Shared ApprovalCard is exercised through its ordinary option + primary action.
  const approval = page.locator(".approval-card");
  await approval.getByText("继续检查", { exact: true }).click();
  await approval
    .getByRole("button", { name: /提交|确认|发送|继续/ })
    .last()
    .click();
  await page.waitForFunction(() => !document.querySelector(".approval-card"));
  checks.push("source question answered through shared ApprovalCard and original source approval");
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  await page
    .locator(".computer-remote-conversation .message-artifact-card")
    .filter({ hasText: "result.md" })
    .first()
    .click();
  const toolDock = page.locator(".app-tools:not([hidden], .is-floating)");
  await toolDock.locator(".artifact-markdown").getByRole("heading", { name: "验收说明" }).waitFor();
  assert(
    await hostPages.B.evaluate(() =>
      window.__computerQA.calls.some(
        (call) =>
          call.method === "desktop_workspace" &&
          call.args.command === "read_preview_page" &&
          call.args.args.offset > 0,
      ),
    ),
  );
  checks.push("source-authorized artifact preview reads multiple pages in the shared file pane");
  await page.evaluate((id) => window.__computerQA.setScope("sessions", id), ids.C);
  await page.getByRole("textbox", { name: "发给 工作电脑 C 的消息", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.__computerQA.computers.getState().active.sessionId),
    "",
  );
  assert.equal(await page.evaluate(() => window.__computerQA.hub.getState().activeSession), "");
  await page.evaluate(() => window.__computerQA.setScope("sessions", "local"));
  await page.locator(".computer-remote-conversation").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__computerQA.hub.getState().activeSession), "");
  await page.evaluate(() => window.__computerQA.setScope("sessions", "all"));
  checks.push(
    "changing session computer clears the previous local/remote conversation and routes the blank composer to the selected computer",
  );
  if (process.argv.includes("--conversation-only")) {
    await toolDock.getByRole("button", { name: "收起工具面板", exact: true }).click();
    await toolDock.waitFor({ state: "hidden" });
    await page.evaluate((id) => {
      window.__computerQA.setScope("sessions", "local");
      window.__computerQA.open(id, "same-session");
    }, ids.B);
    const remote = page.locator(".workbench .computer-remote-conversation");
    const notice = remote.locator(".composer-wrap .computer-scope-notice");
    const showComputer = notice.getByRole("button", { name: "显示所在电脑", exact: true });
    await remote.getByText("已在 B 收到：在 B 继续核对", { exact: true }).waitFor();
    await notice.waitFor();
    assert.equal(await remote.locator(":scope > .context-bar").count(), 0);
    await remote.locator(".composer-area").screenshot({
      path: join(captures, "composer-scope-notice-light.png"),
    });
    await page.setViewportSize({ width: 680, height: 780 });
    await page.evaluate(() => window.__computerQA.setTheme("dark"));
    const noticeBounds = await notice.boundingBox();
    const composerBounds = await remote.locator(".composer").boundingBox();
    assert(noticeBounds.width < composerBounds.width);
    assert(noticeBounds.y + noticeBounds.height <= composerBounds.y);
    assert(composerBounds.x >= 0 && composerBounds.x + composerBounds.width <= 680);
    await remote.locator(".composer-area").screenshot({
      path: join(captures, "composer-scope-notice-dark-narrow.png"),
    });
    const draft = remote.getByRole("textbox", { name: "发给 工作电脑 B 的消息" });
    await draft.fill("筛选切换后保留的草稿");
    await showComputer.focus();
    assert(await showComputer.evaluate((button) => button === document.activeElement));
    await page.keyboard.press("Enter");
    await notice.waitFor({ state: "detached" });
    assert.equal(await remote.getAttribute("data-session-id"), "same-session");
    assert.equal(await draft.textContent(), "筛选切换后保留的草稿");
    await page.waitForFunction(() =>
      document.activeElement?.matches(".computer-remote-conversation .tiptap"),
    );
    assert.equal(
      await page.evaluate(() => window.__computerQA.computers.getState().scopes.sessions),
      ids.B,
    );
    checks.push(
      "compact filter hint stays above the composer and leaves the original draft focused after selecting its computer",
    );
    await report();
    break acceptance;
  }
  await page.evaluate((id) => {
    window.__computerQA.setScope("tasks", id);
    window.__computerQA.hub.getState().update({ page: "inbox" });
  }, ids.B);
  await page.getByText("B 的待跟进任务", { exact: true }).first().waitFor();
  await page.getByText("会话执行 · 整理检查范围", { exact: true }).first().waitFor();
  await shot("remote-task-board-light");
  const footerBar = page.locator(".inbox-sidebar-bottom");
  const footerButton = footerBar.getByRole("button", { name: "接入与测试" });
  const footer = await footerButton.boundingBox();
  assert(footer.height >= 44 && footer.width > 180);
  assert.equal(await footerBar.evaluate((bar) => getComputedStyle(bar).borderTopWidth), "1px");
  await page.locator(".inbox-sidebar-scroll").evaluate((scroll) => {
    const spacer = document.createElement("div");
    spacer.id = "qa-sidebar-spacer";
    spacer.style.height = "1600px";
    scroll.append(spacer);
    scroll.scrollTop = scroll.scrollHeight;
  });
  assert.deepEqual(await footerButton.boundingBox(), footer);
  await page.screenshot({ path: join(output, "task-footer-light.png") });
  await page.evaluate(() => window.__computerQA.setTheme("dark"));
  await page.screenshot({ path: join(output, "task-footer-dark.png") });
  await page.evaluate(() => {
    window.__computerQA.setTheme("light");
    document.querySelector("#qa-sidebar-spacer").remove();
  });
  await page.getByRole("button", { name: "收起任务导航", exact: true }).click();
  await footerButton.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "展开任务导航", exact: true }).click();
  await footerButton.waitFor();
  checks.push(
    "task footer is a full-width 44px action with a separator, stays pinned during long navigation scroll, and survives collapse/theme changes",
  );
  await page.getByRole("button", { name: "查看任务：B 的待跟进任务", exact: true }).click();
  await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("B 的任务已在 A 跟进");
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByText("任务已保存。", { exact: true }).waitFor();
  assert(
    await hostPages.B.evaluate(() =>
      window.__computerQA.calls.some(
        (call) =>
          call.command === "task_inbox_update" && call.args.draft.title === "B 的任务已在 A 跟进",
      ),
    ),
  );
  assert(
    !(await hostPages.C.evaluate(() =>
      window.__computerQA.calls.some((call) => call.command === "task_inbox_update"),
    )),
  );
  await shot("remote-task-detail-light");
  await page.evaluate((id) => window.__computerQA.setScope("tasks", id), ids.C);
  await page.getByRole("button", { name: "查看任务：C 的待跟进任务", exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "任务名称", exact: true }).count(), 0);
  await page.evaluate((id) => window.__computerQA.setScope("tasks", id), ids.B);
  await page.getByRole("button", { name: "查看任务：B 的任务已在 A 跟进", exact: true }).waitFor();
  await hostPages.B.evaluate(() => {
    window.__computerQA.taskGetDelay = 700;
  });
  const beforeTaskReads = await hostPages.B.evaluate(
    () => window.__computerQA.calls.filter((call) => call.command === "task_inbox_get").length,
  );
  await page.getByRole("button", { name: "查看任务：B 的任务已在 A 跟进", exact: true }).click();
  await hostPages.B.waitForFunction(
    (count) =>
      window.__computerQA.calls.filter((call) => call.command === "task_inbox_get").length > count,
    beforeTaskReads,
  );
  await page.evaluate((id) => window.__computerQA.setScope("tasks", id), ids.C);
  await page.getByRole("button", { name: "查看任务：C 的待跟进任务", exact: true }).waitFor();
  await page.waitForTimeout(850);
  assert.equal(await page.getByRole("textbox", { name: "任务名称", exact: true }).count(), 0);
  await hostPages.B.evaluate(() => {
    window.__computerQA.taskGetDelay = 0;
  });
  await shot("task-computer-switch-clears-detail");
  await page.evaluate((id) => window.__computerQA.setScope("tasks", id), ids.B);
  checks.push(
    "changing task computer closes the prior detail; a delayed prior computer response cannot reopen it",
  );
  checks.push(
    "task edit from A persists on B with original revision; unlinked conversation is a read-only original-session entry",
  );
  await page.evaluate((id) => {
    window.__computerQA.setScope("schedules", id);
    window.__computerQA.hub.getState().update({ page: "schedules" });
  }, ids.B);
  await page.getByText("B 的每日检查", { exact: true }).waitFor();
  await shot("remote-schedules-light");
  checks.push("production task board and scheduled-task cards read B source collections");
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "搜索客户端" });
  await search.fill("正文关键词排程验证");
  await page.waitForFunction(
    () => document.querySelector("#global-search-results")?.getAttribute("aria-busy") === "false",
  );
  await page.getByRole("option").filter({ hasText: "B 的每日检查" }).waitFor();
  await shot("remote-search-light");
  await page.keyboard.press("Escape");
  checks.push("scoped search finds source schedule text beyond its compact preview");
  await hostPages.B.evaluate(async () => {
    window.__computerQA.hub.getState().archiveSession("long-session", true);
    await window.__computerQA.push();
  });
  await page.evaluate((id) => {
    window.__computerQA.setScope("sessions", id);
    window.__computerQA.hub
      .getState()
      .update({ page: "settings", settingsTarget: { tab: "archive" } });
  }, ids.B);
  await page.locator(".archive-session").getByText("阅读完整执行记录", { exact: true }).waitFor();
  const archiveSearch = page.getByRole("searchbox", { name: "搜索归档会话" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => window.__computerQA.setTheme(theme), theme);
    await archiveSearch.focus();
    assert(
      await archiveSearch.evaluate((input) => {
        const style = getComputedStyle(input);
        return (
          style.borderTopWidth === "0px" &&
          style.backgroundColor === "rgba(0, 0, 0, 0)" &&
          style.boxShadow === "none" &&
          getComputedStyle(input.parentElement).borderTopWidth === "1px"
        );
      }),
    );
    await page.screenshot({ path: join(output, `archive-search-${theme}.png`) });
  }
  await page.evaluate(() => window.__computerQA.setTheme("light"));
  await archiveSearch.fill("没有匹配的验收名称");
  await page.getByText("没有匹配的归档会话", { exact: true }).waitFor();
  await archiveSearch.fill("");
  checks.push(
    "archive search uses one shared field border with a transparent inner input, retains focus/search behavior in light and dark themes",
  );
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".archive-session"));
  assert(
    !(await hostPages.B.evaluate(
      () =>
        window.__computerQA.hub.getState().sessions.find((session) => session.id === "long-session")
          .archivedAt,
    )),
  );
  checks.push(
    "existing archive page restores B original archived conversation through source routing",
  );

  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  await page.evaluate(() => window.__computerQA.setTheme("dark"));
  await shot("remote-reply-dark");
  await page.evaluate(() => window.__computerQA.setTheme("custom"));
  await shot("remote-reply-custom");
  await page.setViewportSize({ width: 820, height: 780 });
  await page.evaluate(() => window.__computerQA.setTheme("light"));
  await shot("remote-reply-narrow");
  await inspectEnvironment("remote-environment-narrow");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  checks.push(
    "rendered light/dark themes, reduced motion, and 820px desktop window without horizontal document overflow",
  );

  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.C);
  const remoteQueue = page.locator(".computer-remote-conversation .composer-wrap .queue-tray");
  await remoteQueue.getByRole("button", { name: "编辑任务", exact: true }).click();
  await page
    .getByRole("textbox", { name: "队列任务内容", exact: true })
    .fill("我在 A 写下的队列修改");
  await hostPages.C.evaluate(() => window.__computerQA.revoke());
  await page.waitForFunction(() => !document.querySelector('[aria-label="队列任务内容"]'));
  assert.equal(await remoteQueue.count(), 0);
  assert.equal(await page.getByText("C 的排队正文", { exact: true }).count(), 0);
  assert.equal(
    await page.evaluate((id) => window.__computerQA.devices.snapshotFor(id).authorization, ids.C),
    "revoked",
  );
  await shot("remote-revoked-queue-light");
  checks.push(
    "revocation hides an already-open source queue editor and clears source sections while retaining controller draft state",
  );
  await page.evaluate((id) => window.__computerQA.open(id, "same-session"), ids.B);
  await hostPages.B.evaluate(() => window.__computerQA.socket.close());
  await page
    .getByText(/暂时无法连接/)
    .first()
    .waitFor();
  await shot("remote-offline-light");
  assert.equal(await page.locator(".computer-scope-trigger").count(), 1);
  assert(await page.getByRole("button", { name: "发送任务", exact: true }).isDisabled());
  await page.getByRole("textbox", { name: "发给 工作电脑 B 的消息" }).fill("离线草稿仍可编辑");
  checks.push(
    "offline source retains entry and cached transcript, disables sending and preserves editable draft",
  );
  await page.evaluate(async (ids) => {
    await window.__computerQA.devices.removeDevice(ids.B);
    await window.__computerQA.devices.removeDevice(ids.C);
  }, ids);
  await page.waitForFunction(
    () => document.querySelectorAll(".computer-scope-trigger").length === 0,
  );
  checks.push("removing final saved other computer hides the conditional entry");
  await report();
} catch (error) {
  if (browser) {
    for (const context of browser.contexts())
      for (const page of context.pages())
        if (page.url().includes("127.0.0.1")) {
          await writeFile(
            join(output, "failure-" + browser.contexts().indexOf(context) + ".txt"),
            await page
              .locator("body")
              .innerText()
              .catch(() => ""),
          );
          await page
            .screenshot({
              path: join(output, "failure-" + browser.contexts().indexOf(context) + ".png"),
            })
            .catch(() => {});
        }
  }
  console.error(errors);
  throw error;
} finally {
  await browser?.close();
  if (vite) await new Promise((resolve) => vite.close(resolve));
  await relay?.close();
  await rm(temp, { recursive: true, force: true });
}
