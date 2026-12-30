import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";

export async function verifyMobileModelSettings({ page, useHub, smoke, output, send }) {
  const evidence = { passed: false, checks: [], screenshots: [] };
  const pass = (name, details = {}) => {
    evidence.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const settings = page.getByRole("dialog", { name: "选择面板", exact: true });
  const click = (name) => settings.getByRole("button", { name, exact: true }).click();
  const back = () => click("返回任务配置");
  const composer = page.getByRole("textbox", { name: "任务消息", exact: true });
  const newInProject = async (name) => {
    await page.getByRole("button", { name: "切换会话", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "会话列表", exact: true });
    await drawer.getByRole("button", { name: `在项目 ${name} 中新建会话`, exact: true }).click();
    await drawer.waitFor({ state: "hidden" });
    await page.getByTestId("mobile-composer-project-name").filter({ hasText: name }).waitFor();
  };
  const capture = async (name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(output, name + ".png") });
    evidence.screenshots.push(name + ".png");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  const until = async (check) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await page.waitForTimeout(50);
    }
    throw Error("model setting assertion timed out");
  };
  const sendMessage = async (text) => {
    await composer.fill(text);
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await until(() => smoke.sent?.text === text);
    await page.waitForURL(`**/#/chat/${smoke.sent.sessionId}`);
    await page
      .getByTestId("conversation-message-history")
      .getByText(text, { exact: true })
      .waitFor();
    await until(async () => (await composer.inputValue()) === "");
    return useHub.getState().sessions.find((item) => item.id === smoke.sent.sessionId);
  };
  try {
    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await click("选择模型");
    await settings.getByRole("button", { name: "QA Model", exact: true }).waitFor();
    const initialRequests = smoke.modelRequests.length;
    assert.equal(initialRequests, 1);
    await capture("mobile-model-cache");
    for (let i = 0; i < 4; i++) {
      await click("QA Model");
      await click("选择模型");
      await settings.getByRole("button", { name: "QA Model", exact: true }).waitFor();
    }
    assert.equal(smoke.modelRequests.length, initialRequests);
    pass("重复打开模型面板四次，列表保留且没有新增模型请求", { requests: initialRequests });

    await click("刷新模型列表");
    await until(() => smoke.modelRequests.length === initialRequests + 1);
    await settings.getByRole("button", { name: "刷新模型列表", exact: true }).waitFor();
    await until(() => smoke.modelDiscoveries.length === 2);
    await page.waitForTimeout(400);
    assert.equal(smoke.modelRequests.at(-1).refresh, true);
    pass("手动刷新同时绕过手机和电脑端缓存", { discoveries: smoke.modelDiscoveries.length });

    smoke.failModels = true;
    await click("刷新模型列表");
    await settings.getByRole("alert").waitFor();
    assert(await settings.getByRole("button", { name: "QA Model", exact: true }).isVisible());
    await capture("mobile-model-refresh-failure");
    smoke.failModels = false;
    pass("刷新失败时保留已加载的模型并显示可恢复错误");

    await back();
    await click("选择账号实例");
    await click("备用账号");
    await click("选择模型");
    await settings.getByRole("button", { name: "账号专属模型", exact: true }).waitFor();
    assert.equal(await settings.getByRole("button", { name: "QA Model", exact: true }).count(), 0);
    await click("账号专属模型");
    await click("思考深度");
    for (const name of ["低", "中", "高", "极高"])
      await settings.getByRole("button", { name: `思考深度：${name}`, exact: true }).waitFor();
    assert.equal(
      await settings
        .getByText("当前模型未提供可选择的思考深度，使用模型默认设置。", { exact: true })
        .count(),
      0,
    );
    await capture("mobile-model-agent-reasoning");
    pass("账号专属模型未声明深度时，使用 Codex 适配器支持的四档思考深度");
    await back();
    await click("选择账号实例");
    await click("默认账号");
    const beforeReload = smoke.modelRequests.length;
    let releaseRefresh;
    smoke.modelRequestGate = new Promise((resolve) => (releaseRefresh = resolve));
    await page.reload();
    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await until(() => smoke.modelRequests.length === beforeReload + 1);
    await click("选择模型");
    await settings.getByRole("button", { name: "QA Model", exact: true }).waitFor();
    assert.equal(await settings.getByLabel("正在读取模型", { exact: true }).count(), 0);
    assert.equal(await settings.getByRole("alert").count(), 0);
    assert.equal(smoke.modelRequests.at(-1).refresh, false);
    delete smoke.modelRequestGate;
    releaseRefresh();
    pass("账号目录隔离，重新载入后先展示缓存并静默刷新");

    await click("QA Model");
    await click("思考深度");
    for (const name of ["低", "中", "高", "极高"])
      assert(
        await settings.getByRole("button", { name: `思考深度：${name}`, exact: true }).isVisible(),
      );
    await capture("mobile-reasoning-options");
    await page.setViewportSize({ width: 320, height: 740 });
    await capture("mobile-reasoning-options-320");
    await page.setViewportSize({ width: 393, height: 852 });
    await click("思考深度：高");
    await settings
      .getByRole("button", { name: "思考深度", exact: true })
      .getByText("高", { exact: true })
      .waitFor();
    await capture("mobile-reasoning-selected");
    await click("访问权限");
    const backButton = settings.getByRole("button", { name: "返回任务配置", exact: true });
    const permissionLabels = [
      "请求批准",
      "按 Agent 的严格审批模式执行",
      "自动审批",
      "常规项目操作自动通过，越界操作请求批准",
      "完全访问",
      "允许 Agent 自主操作文件和网络",
    ];
    for (const viewport of [
      { width: 320, height: 740 },
      { width: 393, height: 852 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      const [title, backTarget, closeButton, arrowColor, ...labels] = await Promise.all([
        settings.getByRole("heading", { name: "访问权限", exact: true }).boundingBox(),
        backButton.boundingBox(),
        settings.getByRole("button", { name: "关闭选择", exact: true }).boundingBox(),
        backButton.evaluate(async (button) => {
          const icon = button.firstElementChild;
          const { color, fontSize, fontFamily } = getComputedStyle(icon);
          await document.fonts.load(`${fontSize} ${fontFamily}`, icon.textContent);
          return color.match(/\d+/g).slice(0, 3).map(Number);
        }),
        ...permissionLabels.map((label) =>
          settings.getByText(label, { exact: true }).boundingBox(),
        ),
      ]);
      assert(title && backTarget && closeButton);
      const arrow = PNG.sync.read(await backButton.screenshot());
      let firstArrowPixel = Infinity;
      for (let index = 0; index < arrow.data.length; index += 4) {
        if (
          arrowColor.every((channel, offset) => Math.abs(arrow.data[index + offset] - channel) < 20)
        ) {
          firstArrowPixel = Math.min(firstArrowPixel, (index / 4) % arrow.width);
        }
      }
      const arrowLeft = backTarget.x + (firstArrowPixel * backTarget.width) / arrow.width;
      assert(
        labels.every((label) => label && Math.abs(arrowLeft - label.x) <= 1),
        `Permission alignment at ${viewport.width}px: arrow ${arrowLeft}, labels ${labels.map((label) => label?.x).join(", ")}`,
      );
      assert(
        backTarget.width >= 44 &&
          backTarget.height >= 44 &&
          backTarget.x >= 0 &&
          backTarget.x + backTarget.width <= title.x + 1,
      );
      assert(closeButton.x + closeButton.width <= viewport.width);
      await capture(`mobile-permission-alignment-${viewport.width}`);
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await backButton.click({ position: { x: 4, y: 22 } });
    await click("访问权限");
    pass("访问权限弹窗在窄屏、竖屏和横屏保持返回箭头、选项和说明左对齐，返回按钮边缘可点击");
    await settings.getByText("自动审批", { exact: true }).click();
    await page.mouse.click(8, 65);
    await newInProject("移动测试项目 A");
    await capture("mobile-project-conversation");
    const session = await sendMessage("验证从空项目创建会话");
    assert.equal(session.workspaceId, "mobile-project-a");
    assert.equal(session.nativeModel, "qa-model");
    assert.equal(session.reasoningEffort, "high");
    assert.equal(session.permissionMode, "auto");
    pass("从空项目发起会话，电脑端收到项目、模型、思考深度和访问权限");

    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await click("思考深度");
    await click("思考深度：低");
    await until(
      () =>
        useHub.getState().sessions.find((item) => item.id === session.id)?.reasoningEffort ===
        "low",
    );
    await click("思考深度");
    await click("思考深度：自动（默认：中）");
    await until(
      () =>
        useHub.getState().sessions.find((item) => item.id === session.id)?.reasoningEffort ===
        undefined,
    );
    await settings
      .getByRole("button", { name: "思考深度", exact: true })
      .getByText("自动", { exact: true })
      .waitFor();
    await click("访问权限");
    await settings.getByText("请求批准", { exact: true }).click();
    await until(
      () =>
        useHub.getState().sessions.find((item) => item.id === session.id)?.permissionMode === "ask",
    );
    pass("现有会话切换思考深度和访问权限，电脑状态与手机显示一致");

    await page.mouse.click(8, 65);
    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    const next = await sendMessage("验证连续创建会话沿用设置");
    assert.equal(next.workspaceId, "");
    assert.equal(next.nativeModel, "qa-model");
    assert.equal(next.reasoningEffort, "high");
    assert.equal(next.permissionMode, "auto");
    pass("通用新建会话沿用上次新建设置，项目入口只为对应草稿指定项目");

    await page.reload();
    await newInProject("移动测试项目 B");
    const restored = await sendMessage("验证重新载入后从另一个项目创建");
    assert.equal(restored.workspaceId, "mobile-project-b");
    assert.equal(restored.nativeModel, "qa-model");
    assert.equal(restored.reasoningEffort, "high");
    assert.equal(restored.permissionMode, "auto");
    pass("重新载入后，从另一个项目创建会话仍沿用三项设置");

    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await click("选择 Agent");
    await settings.getByText("Claude Code", { exact: true }).click();
    await click("选择模型");
    await click("Claude Sonnet");
    await click("思考深度");
    await click("思考深度：最高");
    await settings
      .getByRole("button", { name: "思考深度", exact: true })
      .getByText("最高", { exact: true })
      .waitFor();
    await page.mouse.click(8, 65);
    const claude = await sendMessage("验证 Claude Code 的模型专属思考深度");
    assert.equal(claude.agentId, "claude");
    assert.equal(claude.nativeModel, "sonnet");
    assert.equal(claude.reasoningEffort, "max");
    pass("移动端可选择 Claude Code 的模型档位，电脑端收到最高思考深度");

    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await click("选择 Agent");
    await settings.getByText("Cursor", { exact: true }).click();
    await click("选择模型");
    await click("Grok 4.7 Low");
    assert.equal(await settings.getByRole("button", { name: "思考深度", exact: true }).count(), 0);
    const cursorRequests = smoke.modelRequests.filter((request) => request.agentId === "cursor");
    assert.equal(cursorRequests.length, 1);
    await click("选择模型");
    await click("Grok 4.7 Extra High Fast");
    assert.equal(await settings.getByRole("button", { name: "思考深度", exact: true }).count(), 0);
    assert.equal(smoke.modelRequests.filter((request) => request.agentId === "cursor").length, 1);
    await page.mouse.click(8, 65);
    const cursor = await sendMessage("验证 Cursor 直接选择模型版本");
    assert.equal(cursor.agentId, "cursor");
    assert.equal(cursor.nativeModel, "grok-4.7-xhigh-fast");
    assert.equal(cursor.reasoningEffort, undefined);
    pass("手机端 Cursor 直接切换版本，只读取一次模型列表");

    send({ type: "consent", allowed: false });
    await page.waitForFunction(
      () => localStorage.getItem("lumo.remote-model-catalogs.v1") === "[]",
    );
    pass("撤销设备授权后清理持久模型缓存，拒绝继续使用旧目录");
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error);
    await page.screenshot({ path: join(output, "failure.png") });
    throw error;
  } finally {
    await writeFile(join(output, "model-settings-result.json"), JSON.stringify(evidence, null, 2));
  }
}
