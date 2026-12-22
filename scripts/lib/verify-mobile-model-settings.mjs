import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyMobileModelSettings({ page, useHub, smoke, output, send }) {
  const evidence = { passed: false, checks: [], screenshots: [] };
  const pass = (name, details = {}) => {
    evidence.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const settings = page.getByRole("dialog", { name: "选择面板", exact: true });
  const click = (name) => settings.getByRole("button", { name, exact: true }).click();
  const back = () => click("返回任务配置");
  const capture = async (name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(output, name + ".png") });
    evidence.screenshots.push(name + ".png");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  const until = async (check) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (check()) return;
      await page.waitForTimeout(50);
    }
    throw Error("model setting assertion timed out");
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
    await page.reload();
    await page.getByRole("button", { name: "任务配置", exact: true }).click();
    await click("选择模型");
    await settings.getByRole("button", { name: "QA Model", exact: true }).waitFor();
    assert.equal(smoke.modelRequests.length, beforeReload);
    pass("账号目录隔离，重新载入页面后恢复持久缓存", {
      requestsAfterReload: smoke.modelRequests.length,
    });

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
    await page.mouse.click(8, 65);
    const composer = page.getByRole("textbox", { name: "任务消息", exact: true });
    await composer.fill("验证移动端模型与思考深度");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await until(() => !!smoke.sent);
    const session = useHub.getState().sessions.find((item) => item.id === smoke.sent.sessionId);
    assert.equal(session.nativeModel, "qa-model");
    assert.equal(session.reasoningEffort, "high");
    pass("新会话通过真实加密协议保存所选模型和高思考深度");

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
    pass("现有会话切换思考深度并恢复自动，电脑状态与手机显示一致");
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
