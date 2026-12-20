import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { taskInboxStage } from "@lumo/protocol/task-inbox";
import { createMobileTaskStateFixture } from "./verify-mobile-task-states.mjs";

// Production mobile export, desktop store/dispatcher and encrypted local relay.
// Native persistence/execution are isolated so no personal task or Agent is touched.
export function createMobileLumoFixture({ useHub, useTaskInbox }) {
  const fixture = createMobileTaskStateFixture({ useHub, useTaskInbox });
  useHub.setState({
    sessions: [],
    schedules: [],
    lumoSettings: { agentId: "codex", permissionMode: "ask" },
  });
  const parent = useHub.getState().newSession("single", "", { kind: "lumo", activate: false });
  const root = parent.id;
  const makeSession = (id, name, kind, status = "completed", inboxId) => ({
    ...parent,
    id,
    name,
    kind: undefined,
    workspaceId: "task-project",
    inboxId,
    status,
    lumoDelegation: {
      parentSessionId: root,
      sourceRunId: "dispatch-turn",
      kind,
      roleId: "reviewer",
      reason: "在 Lumo 项目中实施并核对结果",
    },
    messages: [
      {
        id: `${id}-reply`,
        role: "assistant",
        name: "Codex",
        status,
        time: Date.now(),
        runId: `${id}-run`,
        blocks: [
          {
            id: `${id}-text`,
            type: "text",
            text:
              status === "thinking"
                ? "正在检查移动端入口与执行状态。"
                : "已核对项目归属与会话记录。",
          },
        ],
      },
    ],
  });
  fixture.parentId = root;
  fixture.childId = "lumo-execution";
  fixture.approvals = [];
  const running = {
    ...structuredClone(fixture.items.find((i) => i.id === "waiting")),
    id: "lumo-running",
    title: "修复 Lumo 移动端管家入口",
    sessionId: fixture.childId,
    executionWaiting: undefined,
    source: {
      kind: "agent",
      id: `lumo:${root}`,
      name: "Lumo 管家",
      sessionId: root,
      evidence: "手机管家验收",
      eventId: "lumo-running",
    },
  };
  const queued = {
    ...structuredClone(fixture.items.find((i) => i.id === "default-task")),
    id: "lumo-queued",
    title: "补充手机布局验证",
    sessionId: undefined,
    source: { ...running.source, eventId: "lumo-queued" },
  };
  const review = {
    ...structuredClone(fixture.items.find((i) => i.id === "review")),
    id: "lumo-review",
    title: "验收管家任务归属",
    sessionId: "lumo-review-session",
    source: { ...running.source, eventId: "lumo-review" },
  };
  fixture.items.splice(0, fixture.items.length, running, queued, review);
  const publish = () =>
    useTaskInbox.setState({
      page: {
        items: structuredClone(fixture.items),
        total: fixture.items.length,
        counts: { pending: 1, started: 2, dismissed: 0 },
      },
    });
  fixture.publish = publish;
  useHub.setState({
    sessions: [
      parent,
      makeSession(fixture.childId, running.title, "task", "thinking", running.id),
      makeSession(review.sessionId, review.title, "task", "completed", review.id),
      makeSession("lumo-query", "核对当前项目配置", "session"),
    ],
    approve: async (message, allow) => {
      fixture.approvals.push({ id: message.id, allow });
      useHub.setState({
        sessions: useHub.getState().sessions.map((s) =>
          s.id !== fixture.childId
            ? s
            : {
                ...s,
                status: "thinking",
                messages: s.messages.map((m) =>
                  m.id !== message.id ? m : { ...m, status: "thinking", approval: undefined },
                ),
              },
        ),
      });
      running.executionWaiting = undefined;
      publish();
    },
  });
  const native = fixture.native;
  fixture.native = async (command, args) => {
    if (command === "lumo_work_list")
      return {
        handled: true,
        value: {
          items: [
            ...fixture.items.map((i) => ({
              id: i.id,
              kind: "task",
              title: i.title,
              sessionId: i.sessionId,
              workspaceIds: [i.workspaceId],
              stage: taskInboxStage(i),
              waiting: i.executionWaiting,
              status: i.executionWaiting ? "approval" : i.executionStatus || "queued",
              agentId: i.agentId,
              roleId: "reviewer",
            })),
            {
              id: "lumo-query",
              kind: "session",
              sessionId: "lumo-query",
              title: "核对当前项目配置",
              agentId: "codex",
              status: "completed",
            },
          ],
        },
      };
    const result = await native(command, args);
    if (command === "task_inbox_action" && args.request?.action === "stop") {
      useHub.setState({
        sessions: useHub.getState().sessions.map((s) =>
          s.id === fixture.childId
            ? {
                ...s,
                status: "cancelled",
                messages: s.messages.map((m) => ({
                  ...m,
                  status: "cancelled",
                  approval: undefined,
                })),
              }
            : s,
        ),
      });
    }
    return result;
  };
  fixture.waitForApproval = () => {
    running.executionWaiting = "permission";
    useHub.setState({
      sessions: useHub.getState().sessions.map((s) =>
        s.id !== fixture.childId
          ? s
          : {
              ...s,
              status: "approval",
              messages: s.messages.map((m) => ({
                ...m,
                status: "approval",
                approval: {
                  id: "mobile-lumo-approval",
                  title: "允许运行项目验证",
                  description: "在隔离项目中运行移动端检查",
                  command: "pnpm check",
                },
              })),
            },
      ),
    });
    publish();
  };
  publish();
  return fixture;
}

export async function verifyMobileLumo({
  page,
  fixture,
  useHub,
  output,
  errors,
  alerts,
  engine,
  browserVersion,
}) {
  const evidence = {
    passed: false,
    engine,
    browserVersion,
    checks: [],
    screenshots: [],
    limitations: [
      "生产移动 Web、真实桌面远程分发和加密本地中继；原生持久化与执行回执使用隔离适配器，未调用真实模型或实体手机。",
    ],
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tab = () => page.getByRole("tab", { name: /^Lumo 管家/ });
  const pass = (name) => {
    evidence.checks.push(name);
    console.log("PASS", name);
  };
  const capture = async (name) => {
    const file = `mobile-lumo-${name}.png`;
    await page.screenshot({ path: join(output, file) });
    evidence.screenshots.push(file);
  };
  const close = () => button("关闭管家面板").last().click();
  try {
    await tab().click();
    await page.getByRole("heading", { name: "Lumo 管家", exact: true }).waitFor();
    await button("已安排的工作").waitFor();
    await tab().filter({ hasText: "待你处理" }).waitFor();
    const review = fixture.items.find((item) => item.id === "lumo-review");
    assert.equal(review.stage, "review");
    review.stage = "done";
    fixture.publish();
    await page
      .getByRole("textbox", { name: "任务消息", exact: true })
      .fill("继续跟进 Lumo 项目的移动端修复");
    await button("发送消息").click();
    await page
      .getByTestId("conversation-message-history")
      .getByText("继续跟进 Lumo 项目的移动端修复", { exact: true })
      .waitFor();
    assert.equal(globalThis.__mobileSmoke.sent.sessionId, fixture.parentId);
    assert.equal(useHub.getState().sessions.filter((s) => s.kind === "lumo").length, 1);
    await tab().filter({ hasText: "执行中" }).waitFor();
    pass("待审核任务优先显示待你处理；审核结束后恢复执行状态");
    const avatar = page.getByTestId("mobile-lumo-tab-avatar");
    const transform = () =>
      avatar.evaluate((node) => getComputedStyle(node.firstElementChild).transform);
    const frames = new Set();
    for (let i = 0; i < 5; i++) {
      frames.add(await transform());
      await page.waitForTimeout(180);
    }
    assert(frames.size > 1, "working mascot stayed static");
    pass("执行中的手机 Lumo 形象有实际动作，状态来自管家和子工作");
    await capture("conversation");
    pass("手机发送复用同一管家会话；管家本轮结束后，子执行仍保持执行中提示");
    await button("已安排的工作").click();
    await button("查看执行：修复 Lumo 移动端管家入口").waitFor();
    await button("管理任务：补充手机布局验证").waitFor();
    await page.getByText("验收项目", { exact: false }).first().waitFor();
    assert.equal(await button("查看执行：修复 Lumo 移动端管家入口").count(), 1);
    await capture("work");
    pass("工作面板合并持久回执与项目会话，去重并包含尚未创建执行会话的排队任务");
    for (const width of [320, 393, 768]) {
      await page.setViewportSize({ width, height: 852 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 320) await capture("work-320");
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await button("查看执行：修复 Lumo 移动端管家入口").click();
    await page.getByText("正在检查移动端入口与执行状态。", { exact: true }).waitFor();
    await button("返回 Lumo 管家").waitFor();
    await tab().filter({ hasText: "执行中" }).waitFor();
    await capture("execution");
    pass("从管家进入真实项目执行会话，离开管家后仍显示执行状态，提供返回管家入口");
    await page.goBack();
    await button("已安排的工作").waitFor();
    await page.reload();
    await button("已安排的工作").waitFor();
    assert.equal(useHub.getState().sessions.filter((s) => s.kind === "lumo").length, 1);
    pass("浏览器返回与刷新恢复管家路由，不重复创建会话");
    fixture.waitForApproval();
    await tab().filter({ hasText: "待你处理" }).waitFor();
    await button("已安排的工作").click();
    await button("查看执行：修复 Lumo 移动端管家入口").click();
    await page.getByText("允许运行项目验证", { exact: true }).first().waitFor();
    await capture("approval");
    await button("允许").last().click();
    await tab().filter({ hasText: "执行中" }).waitFor();
    assert.deepEqual(fixture.approvals, [{ id: "lumo-execution-reply", allow: true }]);
    pass("子会话授权等待显示待你处理；手机授权通过原桌面审批链路提交一次");
    await button("返回 Lumo 管家").click();
    await button("管家设置").click();
    await button("管家 Agent").waitFor();
    await button("管家模型").click();
    await button("QA Model").click();
    await button("管家思考深度").click();
    await button("思考深度：高").click();
    await page.getByRole("switch", { name: "每次派发前确认", exact: true }).click();
    await page
      .getByRole("textbox", { name: "管家工作偏好", exact: true })
      .fill("完成后说明手机验收结果");
    await page.getByRole("switch", { name: "使用全部可用角色", exact: true }).click();
    await page.getByRole("checkbox", { name: "写作成员", exact: true }).click();
    await capture("settings");
    await button("保存管家设置").click();
    await page.getByText("已保存，下次执行生效", { exact: true }).waitFor();
    assert.deepEqual(useHub.getState().lumoSettings.roleIds, ["reviewer"]);
    assert.equal(useHub.getState().lumoSettings.nativeModel, "qa-model");
    assert.equal(useHub.getState().lumoSettings.reasoningEffort, "high");
    assert.equal(useHub.getState().lumoSettings.confirmDispatch, true);
    await close();
    await button("管家设置").click();
    await page.getByRole("textbox", { name: "管家工作偏好", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "管家工作偏好", exact: true }).inputValue(),
      "完成后说明手机验收结果",
    );
    await close();
    pass("手机保存 Agent 模型、思考深度、派发确认、工作偏好和角色范围，电脑状态同步且再次打开保持");
    review.stage = "review";
    fixture.publish();
    await button("已安排的工作").click();
    await button("管理任务：验收管家任务归属").click();
    await page.getByText("验收管家任务归属", { exact: true }).waitFor();
    await button("管理任务").click();
    await button("验收完成").click();
    assert.equal(fixture.items.find((i) => i.id === "lumo-review").stage, "done");
    await tab().click();
    await button("已安排的工作").click();
    await button("管理任务：修复 Lumo 移动端管家入口").click();
    await button("管理任务").click();
    await button("停止执行").click();
    await capture("stop-confirmation");
    await button("确认停止").click();
    await page.getByText("已请求停止，等待执行电脑确认", { exact: true }).waitFor();
    assert.equal(fixture.actions.filter((a) => a.action === "stop").length, 1);
    pass("从管家直达任务详情，在手机完成验收与停止确认，操作复用任务中心并携带任务修订号");
    await tab().click();
    await button("已安排的工作").waitFor();
    await page.evaluate(() => {
      window.__qaMuteNetwork = true;
      for (const socket of window.__qaSockets)
        if (socket.readyState === WebSocket.OPEN) socket.close(4000, "QA offline");
    });
    await page.getByTestId("mobile-session-connection-state").waitFor();
    await button("已安排的工作").click();
    await page.getByText("电脑未连接，当前为上次同步的进度。", { exact: true }).waitFor();
    assert(await button("管理任务：修复 Lumo 移动端管家入口").isDisabled());
    await capture("offline");
    await close();
    await page.evaluate(() => {
      window.__qaMuteNetwork = false;
      for (const socket of window.__qaSockets)
        if (socket.readyState < WebSocket.CLOSING) socket.close(4000, "QA online");
      window.dispatchEvent(new Event("online"));
    });
    await page.getByTestId("mobile-session-connection-state").waitFor({ state: "hidden" });
    pass("断线保留管家和工作缓存，禁用远程管理；重连后恢复同步");
    for (const item of fixture.items) {
      item.executionStatus = "completed";
      item.executionWaiting = undefined;
      item.stage = "done";
      item.state = "started";
    }
    fixture.publish();
    useHub.setState({
      sessions: useHub.getState().sessions.map((s) => ({
        ...s,
        status: "completed",
        queuedMessages: [],
        messages: s.messages.map((m) => ({ ...m, status: "completed", approval: undefined })),
      })),
    });
    await page.getByRole("tab", { name: "Lumo 管家", exact: true }).waitFor();
    await page.waitForTimeout(2900);
    const settled = await transform();
    await page.waitForTimeout(300);
    assert.equal(await transform(), settled, "completion motion did not settle");
    await capture("completed");
    pass("全部工作结束后清除执行状态提示");
    await page.emulateMedia({ reducedMotion: "reduce" });
    fixture.items[0].executionStatus = "running";
    fixture.items[0].stage = "running";
    fixture.publish();
    useHub.setState({
      sessions: useHub
        .getState()
        .sessions.map((s) => (s.id === fixture.childId ? { ...s, status: "thinking" } : s)),
    });
    await tab().filter({ hasText: "执行中" }).waitFor();
    await page.waitForTimeout(400);
    const still = await transform();
    await page.waitForTimeout(400);
    assert.equal(await transform(), still, "reduced motion did not stop mascot animation");
    pass("减少动态效果设置会停止形象动作，状态文字仍正常显示");
    assert.deepEqual(errors, []);
    assert.deepEqual(alerts, []);
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error);
    await capture("failure");
    throw error;
  } finally {
    await writeFile(join(output, "mobile-lumo-result.json"), JSON.stringify(evidence, null, 2));
  }
}
