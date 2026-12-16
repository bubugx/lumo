// Production plugin UI with a deterministic host; native transport is covered by verify-workflow-native.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";

const repository = resolve(import.meta.dirname, "..");
const port = Number(process.env.LUMO_COMPOSER_QA_PORT || 17835);
const endpoint = `http://127.0.0.1:${port}`;
const output = resolve(process.env.LUMO_COMPOSER_QA_OUTPUT || "work/workflow-composer");
const mock = `
const listeners = new Map();
window.__qa = { requests: [], cancelled: [], pending: new Map() };
window.lumo = {
  on(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); return () => listeners.get(name).delete(callback); },
  async invoke(method, args = {}) {
    if (method === "workflow.list") return [];
    if (method === "workflow.catalog") return { authoring: true, agents: [{ id: "codex", name: "Codex", installed: true }], roles: [], resources: [], modelSelection: true, userQuestions: true };
    if (method === "workflow.assistantContext") return { agents: [{ id: "codex", name: "Codex" }], profiles: [{ id: "vision", name: "图像模型" }], agentId: "codex", references: [{ id: "resource:review", name: "审核规范", kind: "knowledge", description: "引用审核知识库" }] };
    if (method === "workflow.models") return [{ id: "vision-cli", name: "图像编排模型", isDefault: true }];
    if (method === "workflow.generate") {
      window.__qa.requests.push(structuredClone(args));
      return new Promise((resolve, reject) => window.__qa.pending.set(args.requestId, { resolve, reject }));
    }
    if (method === "workflow.cancelGeneration") { window.__qa.cancelled.push(args.requestId); return null; }
    throw Error("Unexpected mock call: " + method);
  }
};
`;

if (process.argv.includes("--serve")) {
  const [panel, script] = await Promise.all([
    readFile(join(repository, "plugins/workflow-studio/panel.html"), "utf8"),
    readFile(join(repository, "plugins/workflow-studio/index.js"), "utf8"),
  ]);
  const server = createServer((request, response) => {
    if (request.url === "/index.js") {
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      response.end(script);
    } else {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--text:#282828;--text-secondary:#666;--surface:#fff;--border:#e8e8e8;--soft:#f7f7f7;--hover:#f2f2f2;--accent:#555;--muted:#666}:root[data-theme=dark]{--text:#eee;--text-secondary:#aaa;--surface:#202020;--border:#444;--soft:#2a2a2a;--hover:#383838;--accent:#ccc;--on-accent:#202020}</style>${panel}<script>${mock}</script><script src="/index.js"></script></html>`,
      );
    }
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  console.log(`Workflow composer QA ready: ${endpoint}`);
} else {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 900 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  const checks = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (event) => {
    if (event.type() === "error") errors.push(event.text());
  });
  const input = page.locator(".assistant-form .tiptap");
  const form = page.locator(".assistant-form");
  const attachments = form.locator(".attachment-card");
  const send = page.getByRole("button", { name: "发送给 Agent", exact: true });
  const diagram = new PNG({ width: 180, height: 100 });
  for (let y = 0; y < diagram.height; y++)
    for (let x = 0; x < diagram.width; x++) {
      const index = (y * diagram.width + x) * 4;
      const node =
        (x >= 12 && x <= 72 && y >= 32 && y <= 68) || (x >= 108 && x <= 168 && y >= 32 && y <= 68);
      const edge = x > 72 && x < 108 && y >= 49 && y <= 51;
      const color = node ? [225, 233, 243] : edge ? [91, 110, 137] : [255, 255, 255];
      diagram.data.set([...color, 255], index);
    }
  const png = PNG.sync.write(diagram);
  const file = { name: "流程参考.png", mimeType: "image/png", buffer: png };
  const requestCount = () => page.evaluate(() => window.__qa.requests.length);
  const waitRequests = (count) =>
    page.waitForFunction((count) => window.__qa.requests.length === count, count);
  const resolveRequest = (result = { question: "审核未通过时是否返工？", options: [] }) =>
    page.evaluate((result) => {
      [...window.__qa.pending.values()].at(-1).resolve(result);
    }, result);
  const waitIdle = () => page.getByRole("button", { name: "发送给 Agent", exact: true }).waitFor();
  const pasteOrDrop = async (type, name) =>
    input.evaluate(
      (node, { type, name, base64 }) => {
        const data = new DataTransfer();
        data.items.add(
          new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], name, {
            type: "image/png",
          }),
        );
        node.dispatchEvent(
          type === "paste"
            ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
            : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
        );
      },
      { type, name, base64: png.toString("base64") },
    );

  try {
    await page.goto(endpoint);
    await page.getByRole("button", { name: "新建工作流", exact: true }).click();
    await page.getByRole("button", { name: "Agent 编排", exact: true }).click();
    await input.waitFor();
    assert.equal(await send.isDisabled(), true);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "添加文件或图片", exact: true }).click();
    await (await chooser).setFiles(file);
    await attachments.waitFor();
    await form.getByRole("button", { name: "预览 流程参考.png", exact: true }).click();
    await page.getByRole("dialog", { name: "流程参考.png" }).waitFor();
    assert.equal(
      await page
        .getByRole("dialog")
        .locator("img")
        .evaluate((img) => img.complete && img.naturalWidth === 180),
      true,
    );
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    checks.push("文件选择、缩略图、完整预览、Escape 关闭");

    await pasteOrDrop("paste", "粘贴.png");
    await page.waitForFunction(
      () => document.querySelectorAll(".assistant-form .attachment-card").length === 2,
    );
    await pasteOrDrop("drop", "拖入.png");
    await page.waitForFunction(
      () => document.querySelectorAll(".assistant-form .attachment-card").length === 3,
    );
    await form.getByRole("button", { name: "移除附件 粘贴.png", exact: true }).click();
    await form.getByRole("button", { name: "移除附件 拖入.png", exact: true }).click();
    assert.equal(await attachments.count(), 1);
    checks.push("剪贴板图片、拖入图片各添加一次，移除附件");

    await send.click();
    await waitRequests(1);
    await page.waitForFunction(
      () =>
        !document.querySelector(".assistant-form .tiptap").textContent &&
        !document.querySelector(".assistant-form .attachment-card"),
    );
    await input.fill("生成期间写下一条补充");
    await resolveRequest();
    await waitIdle();
    assert.equal(await input.innerText(), "生成期间写下一条补充");
    const first = await page.evaluate(() => window.__qa.requests[0]);
    assert.match(first.prompt, /附件/);
    assert.equal(first.files[0].data, png.toString("base64"));
    checks.push("仅图片发送、立即清空、生成期间编辑、完成后保留新草稿");

    await send.click();
    await waitRequests(2);
    const second = await page.evaluate(() => window.__qa.requests[1]);
    assert.equal(second.history[0].files[0].data, png.toString("base64"));
    await resolveRequest();
    await waitIdle();
    checks.push("澄清追问保留之前的图片字节");

    await input.fill("失败时保留输入");
    await pasteOrDrop("paste", "重试.png");
    await attachments.waitFor();
    await send.click();
    await waitRequests(3);
    await input.fill("新补充");
    await page.evaluate(() =>
      [...window.__qa.pending.values()].at(-1).reject(Error("验收模拟连接失败")),
    );
    await waitIdle();
    assert.match(await input.innerText(), /失败时保留输入[\s\S]*新补充/);
    assert.equal(await attachments.count(), 1);
    checks.push("失败恢复原文字和图片，并保留执行期间的新补充");

    await send.click();
    await waitRequests(4);
    await page.getByRole("button", { name: "停止生成", exact: true }).click();
    await waitIdle();
    assert.equal(await page.evaluate(() => window.__qa.cancelled.length), 1);
    assert.equal(await attachments.count(), 1);
    await resolveRequest({ question: "已取消的迟到结果", options: [] });
    await page.waitForTimeout(60);
    assert.equal(await page.getByText("已取消的迟到结果", { exact: true }).count(), 0);
    checks.push("停止生成恢复草稿，忽略已取消请求的迟到结果");

    await form.getByRole("button", { name: "移除附件 重试.png", exact: true }).click();
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await page.keyboard.insertText("第二行");
    assert.equal(await requestCount(), 4);
    await input.evaluate((node) =>
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          keyCode: 229,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    assert.equal(await requestCount(), 4);
    await input.press("Enter");
    await waitRequests(5);
    await resolveRequest();
    await waitIdle();
    checks.push("Shift+Enter 换行、中文组词回车不提交、Enter 提交");

    await input.fill("@");
    await page.getByRole("option", { name: /审核规范/ }).click();
    assert.equal(await input.locator('[data-type="mention"]').count(), 1);
    checks.push("共享 @ 资源建议与引用插入");
    await input.fill("根据这张流程图整理审批和返工步骤");
    await form.locator('input[type="file"]').setInputFiles(file);
    await attachments.waitFor();
    await page.getByText("验收模拟连接失败", { exact: true }).waitFor({ state: "hidden" });
    await page.screenshot({ path: join(output, "composer-light.png") });
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.screenshot({ path: join(output, "composer-dark.png") });
    await page.setViewportSize({ width: 860, height: 700 });
    await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
    const bounds = await form.evaluate((form) => {
      const box = form.getBoundingClientRect();
      return [
        ...form.querySelectorAll(
          '.assistant-send, .assistant-attach, [role="combobox"], .rich-editor',
        ),
      ].every((node) => {
        const rect = node.getBoundingClientRect();
        return rect.left >= box.left - 1 && rect.right <= box.right + 1;
      });
    });
    assert.equal(bounds, true);
    await page.screenshot({ path: join(output, "composer-narrow.png") });
    checks.push("浅色、深色、窄面板的附件与发送控件布局");

    await form.locator('input[type="file"]').setInputFiles({
      name: "too-large.png",
      mimeType: "image/png",
      buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
    });
    await page.getByText("单个附件不能超过 20 MB", { exact: true }).waitFor();
    assert.equal(await attachments.count(), 1);
    checks.push("超过单文件限制时显示错误并保留已有附件");
    assert.deepEqual(errors, []);
    await writeFile(
      join(output, "browser-result.json"),
      JSON.stringify({ passed: true, checks, consoleErrors: errors }, null, 2),
    );
    console.log(`PASS ${checks.length} workflow composer scenarios`);
  } catch (error) {
    await page.screenshot({ path: join(output, "composer-failure.png") });
    await writeFile(
      join(output, "browser-result.json"),
      JSON.stringify(
        { passed: false, checks, error: String(error.stack || error), consoleErrors: errors },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await browser.close();
  }
}
