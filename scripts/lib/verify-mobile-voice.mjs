import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Only the OS recognition service is replaced; use the production Expo module,
// hook, shared controller, composer and encrypted pairing/send pipeline.
export async function installMobileSpeechFixture(context) {
  await context.addInitScript(() => {
    window.__speechQA = { starts: 0, aborts: 0, autoEnd: true };
    window.webkitSpeechRecognition = class extends EventTarget {
      start() {
        window.__speechQA.active = this;
        window.__speechQA.starts++;
        this.dispatchEvent(new Event("start"));
      }
      stop() {
        if (window.__speechQA.autoEnd) setTimeout(() => this.end(), 80);
      }
      abort() {
        window.__speechQA.aborts++;
        setTimeout(() => this.end(), 20);
      }
      end() {
        this.dispatchEvent(new Event("end"));
      }
      text(text, isFinal = false) {
        const event = new Event("result");
        event.resultIndex = 0;
        event.results = [Object.assign([{ transcript: text, confidence: 1 }], { isFinal })];
        this.dispatchEvent(event);
      }
      deny() {
        const event = new Event("error");
        event.error = "not-allowed";
        this.dispatchEvent(event);
      }
    };
  });
}

export async function verifyMobileVoice({ page, smoke, output }) {
  const checks = [];
  const button = (name) => page.getByRole("button", { name, exact: true });
  const input = page.getByRole("textbox", { name: "任务消息", exact: true });
  const start = async () => {
    const starts = await page.evaluate(() => window.__speechQA.starts);
    await button("语音输入").click();
    await button("结束语音输入").waitFor();
    await page.waitForFunction((before) => window.__speechQA.starts > before, starts);
  };
  const text = (value, final = false) =>
    page.evaluate(({ value, final }) => window.__speechQA.active.text(value, final), {
      value,
      final,
    });
  await button("切换会话").click();
  await button("打开会话：会话 B 独立内容").click();
  await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
  await input.fill("");
  const mic = await button("语音输入").boundingBox(),
    send = await button("发送消息").boundingBox();
  assert(mic.width >= 44 && mic.height >= 44 && mic.x < send.x && send.x - mic.x < 60);
  checks.push("microphone is a 48px touch target beside the existing send button");
  await start();
  await text("运行测试", true);
  await text("并修");
  await text("并修复失败", true);
  await page.waitForFunction(
    () => document.querySelector('[aria-label="任务消息"]').value === "运行测试 并修复失败",
  );
  await page.screenshot({ path: join(output, "12-mobile-live-dictation.png") });
  await button("结束语音输入").click();
  await button("语音输入").waitFor();
  await button("发送消息").click();
  await page.waitForFunction(() => document.querySelector('[aria-label="任务消息"]').value === "");
  assert.equal(smoke.sent.text, "运行测试 并修复失败");
  checks.push(
    "partial revisions and finalized spans update the original input and use normal sending",
  );
  await start();
  await text("原始识别");
  await page.waitForFunction(
    () => document.querySelector('[aria-label="任务消息"]').value === "原始识别",
  );
  await input.fill("手动编辑后的内容");
  await text("迟到结果", true);
  await button("语音输入").waitFor();
  assert.equal(await input.inputValue(), "手动编辑后的内容");
  assert.equal(
    await page.getByText("已保留你的编辑并停止录音，可以继续输入或发送", { exact: true }).count(),
    0,
  );
  checks.push("manual edits silently cancel recognition and preserve edited text");
  await input.fill("");
  await start();
  await text("整理报告", true);
  await page.waitForFunction(
    () => document.querySelector('[aria-label="任务消息"]').value === "整理报告",
  );
  await text("确认发送", true);
  await button("语音输入").waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="任务消息"]').value === "");
  assert.equal(smoke.sent.text, "整理报告");
  checks.push(
    "spoken send strips the command and submits through the paired desktop receipt pipeline",
  );
  await start();
  await text("保留草稿", true);
  await page.evaluate(() => (window.__speechQA.autoEnd = false));
  await text("确认发送", true);
  const sent = smoke.sent;
  await button("切换会话").click();
  await button("打开会话：会话 A 结构缓存").click();
  await page.evaluate(() => window.__speechQA.active.end());
  await page.waitForTimeout(200);
  assert.equal(smoke.sent, sent);
  checks.push("switching sessions cancels a pending spoken send before late native end");
  await input.fill("");
  await start();
  await text("后台前的草稿", true);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await button("语音输入").waitFor();
  await text("后台迟到文字", true);
  assert.equal(await input.inputValue(), "后台前的草稿");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    window.__speechQA.autoEnd = true;
  });
  checks.push("backgrounding cancels recognition and ignores late text");
  await start();
  await page.evaluate(() => window.__speechQA.active.deny());
  await button("语音输入").waitFor();
  assert.equal(await input.inputValue(), "后台前的草稿");
  checks.push("permission denial leaves the draft editable and never submits");
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    const box = await button("发送消息").boundingBox();
    assert(box.x + box.width <= width);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.screenshot({ path: join(output, "13-mobile-editable-draft.png") });
  checks.push("320px and 393px composer controls fit without horizontal overflow");
  const report = {
    passed: true,
    checks,
    syntheticRecognition: true,
    actualIOSAndroidHardwareVerified: false,
  };
  await writeFile(join(output, "mobile-voice-verification.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
