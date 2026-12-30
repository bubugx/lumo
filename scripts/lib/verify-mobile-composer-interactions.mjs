import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyMobileComposerInteractions({
  page,
  fixture,
  smoke,
  useHub,
  output,
  engine,
}) {
  const result = { passed: false, fixtureOnly: true, engine, checks: [], measurements: {} };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const input = page.getByRole("textbox", { name: "任务消息", exact: true });
  const panel = page.getByTestId("mobile-composer-suggestions");
  const dock = page.getByTestId("mobile-composer-dock");
  const nav = page.getByTestId("mobile-bottom-navigation");
  const pass = (name) => {
    result.checks.push(name);
    console.log("PASS", name);
  };
  const shot = (name) => page.screenshot({ path: join(output, `${name}-${engine}.png`) });
  const visibleWithin = async (node, container) => {
    const row = await node.boundingBox(),
      bounds = await container.boundingBox();
    assert(row && bounds);
    assert(
      row.y >= bounds.y - 1 && row.y + row.height <= bounds.y + bounds.height + 1,
      JSON.stringify({ row, bounds }),
    );
  };
  const choose = async (files) => {
    const chooser = page.waitForEvent("filechooser");
    await button("添加文件或图片").click();
    await (await chooser).setFiles(files);
  };
  const removeAll = async () => {
    const items = page.getByRole("button", { name: /^移除附件：/ });
    while (await items.count()) await items.first().click();
  };
  const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
  try {
    const project = page.getByTestId("mobile-composer-project");
    const projectLabel = project.getByTestId("mobile-composer-project-name");
    const projectTooltip = page.getByRole("tooltip");
    const projectName = useHub
      .getState()
      .workspaces.find((item) => item.id === "composer-long-project").name;
    const settings = button("任务配置");
    const menu = page.getByRole("dialog", { name: "选择面板", exact: true });
    const toolbarButtons = [
      "会话模式",
      "添加文件或图片",
      "引用内容或电脑",
      "插入命令",
      "任务配置",
    ].map(button);
    const toolbarBounds = () => Promise.all(toolbarButtons.map((item) => item.boundingBox()));
    const showProjectTooltip = async () => {
      await button(`查看完整名称：${projectName}`).tap();
      await projectTooltip.getByText(projectName, { exact: true }).waitFor();
      const { width, height } = page.viewportSize();
      const box = await projectTooltip.boundingBox();
      assert(box && box.x >= 0 && box.y >= 0);
      assert(box.x + box.width <= width && box.y + box.height <= height);
      await page
        .getByTestId("mobile-composer-project-tooltip-backdrop")
        .tap({ position: { x: 4, y: 4 } });
      await projectTooltip.waitFor({ state: "detached" });
      await menu.waitFor({ state: "hidden" });
    };
    const viewports = [
      { width: 320, height: 852 },
      { width: 393, height: 852 },
      { width: 844, height: 390 },
    ];
    await menu.waitFor({ state: "hidden" });
    await toolbarButtons[0].waitFor();
    await project.waitFor({ state: "detached" });
    assert.equal(await dock.getByText("无项目", { exact: true }).count(), 0);
    await shot("composer-no-project");
    const toolbarWithoutProject = [];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      toolbarWithoutProject.push(await toolbarBounds());
    }
    await page.setViewportSize(viewports[1]);
    await settings.click();
    await menu.getByRole("button", { name: "选择项目", exact: true }).click();
    await menu.getByText(projectName, { exact: true }).click();
    await menu.getByRole("button", { name: "关闭选择", exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    for (const [index, viewport] of viewports.entries()) {
      await page.setViewportSize(viewport);
      const bounds = await dock.boundingBox();
      const chosen = await project.boundingBox();
      const toolbar = await toolbarBounds();
      assert(chosen.x + chosen.width <= toolbar[0].x && chosen.width <= 96);
      for (const [i, item] of toolbar.entries()) {
        assert(Math.abs(item.width - toolbarWithoutProject[index][i].width) < 1);
        assert(item.x + item.width <= bounds.x + bounds.width);
      }
      assert(
        await projectLabel.evaluate((node) => {
          const css = getComputedStyle(node);
          return (
            css.textOverflow === "ellipsis" &&
            node.clientWidth >= 24 &&
            node.scrollWidth > node.clientWidth
          );
        }),
      );
      await shot(`composer-long-project-${viewport.width}`);
      await showProjectTooltip();
    }
    await page.setViewportSize(viewports[1]);
    await button(`选择项目：${projectName}`).tap();
    await menu.getByText("QA", { exact: true }).tap();
    await menu.waitFor({ state: "hidden" });
    await button("选择项目：QA").tap();
    assert.equal(await projectTooltip.count(), 0);
    await menu.getByText("无项目", { exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    await project.waitFor({ state: "detached" });
    pass(
      "320、393 和 844 像素下首行项目名称省略时可轻触查看全名，文件夹可打开选择器，短名称直接打开选择器",
    );

    await button("切换会话").click();
    await button("打开会话：会话 A 结构缓存").click();
    await button("关闭会话列表").waitFor({ state: "detached" });
    await showProjectTooltip();
    assert.equal(await button(`选择项目：${projectName}`).count(), 0);
    pass("已有会话也可轻触省略的名称查看完整项目名");

    await button("切换会话").click();
    await button("打开会话：会话 B 独立内容").click();
    await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
    await button("关闭会话列表").waitFor({ state: "detached" });
    for (const [width, colorScheme] of [
      [320, "dark"],
      [393, "light"],
    ]) {
      await page.setViewportSize({ width, height: 852 });
      await page.emulateMedia({ colorScheme });
      await input.fill("核对发布记录");
      const small = await input.boundingBox();
      const measured = await input.evaluate((node) => {
        const style = getComputedStyle(node);
        const field = node.getBoundingClientRect();
        const parent = node.parentElement.getBoundingClientRect();
        return {
          border: style.borderTopWidth,
          outline: style.outlineStyle,
          shadow: style.boxShadow,
          background: style.backgroundColor,
          overflow: style.overflowY,
          offset: field.left - parent.left,
          remaining: parent.right - field.right,
        };
      });
      assert.deepEqual(measured, {
        border: "0px",
        outline: "none",
        shadow: "none",
        background: "rgba(0, 0, 0, 0)",
        overflow: "hidden",
        offset: 0,
        remaining: 0,
      });
      assert.equal(small.height, 44);
      const voice = await button("语音输入").boundingBox();
      const send = await button("发送消息").boundingBox();
      assert(voice.y >= small.y + small.height && voice.x + voice.width <= send.x);
      assert.equal(send.x + send.width, small.x + small.width);
      assert.equal(voice.y + voice.height, send.y + send.height);
      await input.blur();
      await page.mouse.click(small.x + 12, voice.y + voice.height / 2);
      assert(await input.evaluate((node) => document.activeElement === node));
      await input.fill("核对发布记录\n确认相关任务\n汇总修改结果");
      assert((await input.boundingBox()).height > small.height);
      assert((await input.boundingBox()).height < 132);
      await input.fill("核对发布记录并确认相关任务。\n".repeat(15));
      assert.equal((await input.boundingBox()).height, 132);
      assert(
        await input.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
          const canScroll = getComputedStyle(node).overflowY === "auto" && node.scrollTop > 0;
          node.scrollTop = 0;
          return canScroll;
        }),
      );
      await shot(`composer-max-height-${width}`);
      await input.fill("");
      assert.equal((await input.boundingBox()).height, small.height);
    }
    pass("正文占满整行，右下角按钮与正文分行，左侧空白可聚焦，输入区 44–132 像素自适应");
    const baseline = await dock.boundingBox();
    await input.fill("@");
    await panel.waitFor();
    await button("显示更多").click();
    await panel.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    const last = button("选择引用：引用样例 25");
    await visibleWithin(last, panel);
    assert(Math.abs((await dock.boundingBox()).y - baseline.y) < 2);
    assert((await panel.boundingBox()).y + (await panel.boundingBox()).height <= baseline.y);
    await shot("mention-list-above-input");
    pass("@ 建议和电脑建议共用可滚动列表，末项完整位于输入框上方且输入区位置稳定");

    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await input.focus();
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "height", { configurable: true, value: 340 });
        Object.defineProperty(visualViewport, "offsetTop", { configurable: true, value: 122 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector('[data-testid="mobile-bottom-navigation"]'))
            .display === "none",
      );
      await panel.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await visibleWithin(last, panel);
      const listBounds = await panel.boundingBox(),
        inputBounds = await input.boundingBox();
      assert(listBounds.y >= 122 && listBounds.y + listBounds.height <= inputBounds.y);
      assert(inputBounds.y + inputBounds.height <= 462);
      assert(await input.evaluate((node) => document.activeElement === node));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await shot(`mention-keyboard-${width}`);
      await page.evaluate(() => {
        delete visualViewport.height;
        delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await nav.waitFor({ state: "visible" });
    }
    await last.click();
    assert((await input.inputValue()).includes("@引用样例 25"));
    await panel.waitFor({ state: "hidden" });
    await button("移除引用：引用样例 25").click();
    await input.fill("");
    await input.blur();
    pass(
      "320/393 像素宽度及键盘缩小、Safari 视口偏移时，建议可滚动选择，底栏隐藏并在收起键盘后恢复",
    );

    const files = Array.from({ length: 15 }, (_, i) => ({
      name: i % 2 ? `附件-${i}.txt` : `图片-${i}.png`,
      mimeType: i % 2 ? "text/plain" : "image/png",
      buffer: i % 2 ? Buffer.from(`附件内容 ${i}`) : Buffer.from(smoke.image, "base64"),
    }));
    await choose(files);
    await button("移除附件：图片-14.png").waitFor({ timeout: 60000 });
    assert.equal(await page.getByRole("button", { name: /^移除附件：/ }).count(), 15);
    await shot("fifteen-attachments");
    await button("发送消息").click();
    await page.getByText("电脑暂时无法接收，请重试", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^移除附件：/ }).count(), 15);
    await button("发送消息").click();
    await page
      .getByRole("button", { name: /^移除附件：/ })
      .first()
      .waitFor({ state: "hidden" });
    assert.equal(smoke.sent.files.length, 15);
    for (let index = 0; index < files.length; index++)
      assert.equal(
        digest(await readFile(smoke.sent.files[index].path)),
        digest(files[index].buffer),
      );
    pass("实际文件选择器一次上传并发送 15 个图片/文件，失败保留附件后重试，全部文件字节一致");

    const payload = Buffer.alloc(1100000, "手机附件完整性校验");
    smoke.mobileInput.dropNextChunk = true;
    await choose([{ name: "断线恢复.txt", mimeType: "text/plain", buffer: payload }]);
    await page.waitForFunction(() => window.__qaSockets.length > 0);
    for (let i = 0; i < 400 && !smoke.mobileInput.waitingChunk; i++) await page.waitForTimeout(25);
    assert(
      smoke.mobileInput.waitingChunk,
      "host must accept a chunk before its acknowledgement is dropped",
    );
    await page.evaluate(() => window.__qaSockets.forEach((socket) => socket.close()));
    await button("移除附件：断线恢复.txt").waitFor({ timeout: 60000 });
    const replay = fixture.requests.filter(
      ({ method, args }) =>
        method === "upload_chunk" &&
        args.uploadId === smoke.mobileInput.waitingChunk.uploadId &&
        args.offset === 0,
    );
    assert.equal(replay.length, 2);
    await button("发送消息").click();
    await button("移除附件：断线恢复.txt").waitFor({ state: "hidden", timeout: 30000 });
    assert.equal(digest(await readFile(smoke.sent.files[0].path)), digest(payload));
    assert.equal(
      useHub
        .getState()
        .sessions.find((s) => s.id === "switch-b")
        .messages.filter(
          (m) => m.role === "user" && m.attachments?.some((file) => file.name === "断线恢复.txt"),
        ).length,
      1,
    );
    await shot("upload-recovered-and-sent");
    pass(
      "真实 WebSocket 断开后恢复同一上传；确认丢失不重复写入，发送失败保留附件，重试只产生一条消息，SHA-256 一致",
    );

    for (const legacy of [false, true]) {
      smoke.mobileInput.legacy = legacy;
      const name = legacy ? "legacy-speed.txt" : "new-speed.txt";
      const start = performance.now(),
        before = fixture.requests.length;
      await choose([{ name, mimeType: "text/plain", buffer: payload }]);
      await button(`移除附件：${name}`).waitFor({ timeout: 60000 });
      const chunks = fixture.requests
        .slice(before)
        .filter((request) => request.method === "upload_chunk");
      result.measurements[legacy ? "legacy" : "current"] = {
        ms: Math.round(performance.now() - start),
        chunks: chunks.length,
        maxChunkCharacters: Math.max(...chunks.map(({ args }) => args.data.length)),
      };
      await removeAll();
    }
    assert.equal(result.measurements.current.chunks, 3);
    assert.equal(result.measurements.legacy.chunks, 6);
    assert.equal(result.measurements.current.maxChunkCharacters, 524288);
    assert.equal(result.measurements.legacy.maxChunkCharacters, 262144);
    pass("同一 1.1 MB 文件分块往返从 6 次降至 3 次，旧电脑协商自动使用原分块大小");
    result.passed = true;
  } catch (error) {
    result.error = String(error);
    await shot("composer-interactions-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, `composer-interactions-${engine}.json`),
      JSON.stringify(result, null, 2),
    );
  }
}
