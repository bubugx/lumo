import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyMobileSessionRecovery({
  page,
  fixture,
  useHub,
  dispatch,
  send,
  output,
  alerts,
}) {
  const evidence = {
    passed: false,
    checks: [],
    limitations: ["真实移动 web 客户端、生产桌面分发与加密中继；未使用实体 Android 或真实 Agent。"],
  };
  const pass = (name, details = {}) => {
    evidence.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const until = async (check) => {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      if (check()) return;
      await page.waitForTimeout(30);
    }
    throw Error("recovery fixture condition timed out");
  };
  const capture = async (name) => page.screenshot({ path: join(output, name + ".png") });
  const open = async (name) => {
    await button("切换会话").click();
    await button("打开会话：" + name).click();
    await page.getByRole("dialog", { name: "会话列表", exact: true }).waitFor({ state: "hidden" });
  };
  const disconnect = () =>
    page.evaluate(() => {
      window.__qaMuteNetwork = true;
      for (const socket of window.__qaSockets)
        if (socket.readyState === WebSocket.OPEN) socket.close(4000, "QA network interruption");
    });
  const reconnect = () =>
    page.evaluate(() => {
      window.__qaMuteNetwork = false;
      for (const socket of window.__qaSockets)
        if (socket.readyState < WebSocket.CLOSING) socket.close(4000, "QA network restored");
      window.dispatchEvent(new Event("online"));
    });
  try {
    await open("会话 A 结构缓存");
    await page.getByText("会话 A 已完整显示", { exact: true }).waitFor();
    await page.getByTestId("conversation-message-history").evaluate((node) => {
      node.scrollTop = 0;
    });
    await until(() => fixture.pendingHistory.length > 0);
    const stale = fixture.pendingHistory[0];
    await open("会话 B 独立内容");
    await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
    send({ type: "response", id: stale.id, error: "桌面连接已断开" });
    await page.waitForTimeout(150);
    assert.deepEqual(alerts, []);
    assert.equal(await page.getByText(/历史消息暂时无法读取|会话暂时无法更新/).count(), 0);
    pass("旧会话历史请求迟到失败不会给当前会话弹窗或覆盖同步状态");
    await capture("stale-history-error-isolated");
    fixture.holdHistory = false;
    await open("会话 A 结构缓存");
    await page.getByText("会话 A 已完整显示", { exact: true }).waitFor();
    await page.waitForTimeout(100);
    await button("加载更早的消息").evaluate((node) => node.click());
    await page.getByText("历史阅读位置 0", { exact: true }).waitFor();
    pass("返回原会话重新读取历史，旧请求 finally 不会阻塞新请求");

    await open("会话 C 执行中");
    await page.getByText("会话 C 初始进展", { exact: true }).waitFor();
    await disconnect();
    await page.getByTestId("mobile-session-connection-state").waitFor();
    await page.getByText("连接未同步 · 上次显示执行中", { exact: true }).waitFor();
    assert.equal(await button("停止").isDisabled(), true);
    assert.deepEqual(alerts, []);
    await capture("connection-interrupted-cached-execution");
    pass("真实 socket 断开保留会话，标明缓存执行状态并禁用停止，不弹阻断警告");
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "switch-c"
          ? session
          : {
              ...session,
              messages: [
                ...session.messages,
                {
                  id: "c-network-progress",
                  role: "assistant",
                  name: "Agent",
                  time: Date.now(),
                  status: "thinking",
                  blocks: [
                    {
                      id: "c-network-progress-text",
                      type: "text",
                      text: "网络恢复后自动同步的新进展",
                    },
                  ],
                },
              ],
            },
      ),
    });
    await reconnect();
    await page.getByText("网络恢复后自动同步的新进展", { exact: true }).waitFor();
    assert.equal(await page.getByTestId("mobile-session-connection-state").count(), 0);
    assert.equal(await button("停止").isDisabled(), false);
    assert.deepEqual(alerts, []);
    await capture("connection-restored-new-messages");
    pass("同一会话重连后自动补拉最新消息和执行状态");

    fixture.holdStop = true;
    await button("停止").click();
    await until(() => fixture.requests.some((request) => request.method === "stop_run"));
    await disconnect();
    await page.getByText(/操作结果尚未确认，请恢复连接后检查会话，再手动重试/).waitFor();
    await capture("write-outcome-unconfirmed");
    const stops = fixture.requests.filter((request) => request.method === "stop_run").length;
    await reconnect();
    await page.getByText("Agent 正在执行", { exact: true }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(fixture.requests.filter((request) => request.method === "stop_run").length, stops);
    assert.equal(stops, 1);
    assert.deepEqual(alerts, []);
    await capture("write-not-replayed-after-recovery");
    pass("停止操作在断线后显示未核实结果，重连不自动重放写操作", { stopRequests: stops });
    assert(
      fixture.requests.filter(
        (request) => request.method === "view_session" && request.args?.sessionId === "switch-c",
      ).length >= 2,
    );
    pass("会话订阅按重连代次重新同步，移动端没有系统 Alert", { alerts: alerts.length });
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error.stack || error);
    evidence.requests = fixture.requests;
    console.log(
      JSON.stringify({
        recoveryRequests: fixture.requests,
        pendingHistory: fixture.pendingHistory.map((request) => request.id),
      }),
    );
    await capture("recovery-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, "mobile-session-recovery-result.json"),
      JSON.stringify(evidence, null, 2) + "\n",
    );
  }
}
