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
  const history = page.getByTestId("conversation-message-history");
  const position = (id, scroll = false) =>
    history.evaluate(
      (viewport, { id, scroll }) => {
        const row = viewport.querySelector(`#conversation-message-${id}`);
        if (!row) return null;
        const top = () => row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        if (scroll) {
          const deltaY = top() - 36;
          viewport.dispatchEvent(new WheelEvent("wheel", { deltaY }));
          viewport.scrollTop += deltaY;
        }
        return top();
      },
      { id, scroll },
    );
  const until = async (check, timeout = 20_000) => {
    const end = Date.now() + timeout;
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
    await history.evaluate((node) => {
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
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
    const versionRequestsBefore = fixture.requests.filter(
      (request) => request.method === "message_history",
    ).length;
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "switch-a"
          ? session
          : {
              ...session,
              messages: session.messages.map((message, index) =>
                index !== 0
                  ? message
                  : {
                      ...message,
                      blocks: [{ ...message.blocks[0], text: "历史阅读位置 0 · 新版本" }],
                    },
              ),
            },
      ),
    });
    await button("加载更早的消息").evaluate((node) => node.click());
    await page.getByText(/电脑上的历史内容已更新，稍后自动继续同步/).waitFor();
    await page.waitForTimeout(700);
    assert.equal(
      fixture.requests.filter((request) => request.method === "message_history").length,
      versionRequestsBefore + 1,
    );
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await page.getByText("历史阅读位置 0 · 新版本", { exact: true }).waitFor();
    pass("历史页版本领先于被扣留的快照时进入退避，700ms内只请求1次，新快照到达后继续读取");
    pass("返回原会话重新读取历史，旧请求 finally 不会阻塞新请求");

    const readingOffset = await position("a-history-4", true);
    assert.equal(readingOffset, 36);
    const historyRequestsBefore = fixture.requests.length;
    const pendingBeforeRepair = fixture.pendingHistory.length;
    fixture.dropForcedViewOnce = true;
    fixture.holdHistoryCursor = "a-history-9";
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) => {
        if (session.id !== "switch-a") return session;
        const messages = session.messages.slice();
        messages.splice(5, 0, {
          id: "a-inserted-earlier-turn",
          role: "assistant",
          name: "Agent",
          time: Date.now(),
          status: "completed",
          blocks: [{ id: "a-inserted-text", type: "text", text: "较早轮次新增的完整历史" }],
        });
        return { ...session, messages };
      }),
    });
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await button("加载更早的消息").waitFor();
    await button("加载更早的消息").evaluate((node) => node.click());
    await until(() =>
      fixture.requests
        .slice(historyRequestsBefore)
        .some(
          (request) =>
            request.method === "view_session" &&
            request.args?.sessionId === "switch-a" &&
            !request.args.version,
        ),
    );
    await page.getByText(/历史消息同步中断，恢复后会自动继续/).waitFor({ timeout: 35_000 });
    await until(
      () =>
        fixture.requests
          .slice(historyRequestsBefore)
          .filter(
            (request) =>
              request.method === "view_session" &&
              request.args?.sessionId === "switch-a" &&
              !request.args.version,
          ).length === 2,
      10_000,
    );
    pass("首次修复窗口读取超时后保留历史需求与修复额度，同一版本自动重试并成功");
    await until(() => fixture.pendingHistory.length > pendingBeforeRepair);
    assert.equal(await position("a-history-4"), readingOffset, "修复补页未到达时保留旧消息");
    const continuedOffset = await position("a-history-6", true);
    assert.equal(continuedOffset, 36);
    const repairPage = fixture.pendingHistory.at(-1);
    fixture.holdHistoryCursor = undefined;
    send({ type: "response", id: repairPage.id, result: await dispatch(repairPage) });
    await page.getByText("较早轮次新增的完整历史", { exact: true }).waitFor();
    const repairedOffset = await position("a-history-6");
    assert(
      repairedOffset !== null && Math.abs(repairedOffset - continuedOffset) < 3,
      JSON.stringify({ continuedOffset, repairedOffset }),
    );
    pass("历史窗口修复期间可以继续滚动，补页完成后仍停在同一条旧消息", {
      continuedOffset,
      repairedOffset,
    });
    await page.getByText("较早轮次新增的完整历史", { exact: true }).scrollIntoViewIfNeeded();
    assert.equal(await page.getByText(/历史消息暂时无法读取|历史消息读取失败/).count(), 0);
    assert.deepEqual(alerts, []);
    await capture("empty-history-page-repaired");
    pass("较早轮次插入消息后，合法空历史页触发目标窗口重读，缺失消息可继续分页取回且不弹读取失败");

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

    fixture.holdStop = false;
    await open("会话 B 独立内容");
    await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
    await open("会话 C 执行中");
    await page.getByText("网络恢复后自动同步的新进展", { exact: true }).waitFor();
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "switch-c"
          ? session
          : {
              ...session,
              status: "approval",
              messages: [
                ...session.messages,
                {
                  id: "c-stale-approval",
                  runId: "c-approval-run",
                  role: "assistant",
                  name: "Agent",
                  time: Date.now(),
                  status: "approval",
                  approval: {
                    id: "c-approval-instance",
                    title: "过期审批验收",
                    input: {},
                    question: false,
                  },
                  blocks: [],
                },
              ],
            },
      ),
    });
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await page.getByText("过期审批验收", { exact: true }).waitFor();
    await capture("expired-approval-before-refresh");
    // Resolve on the source without pushing its next snapshot, reproducing a stale card.
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "switch-c"
          ? session
          : {
              ...session,
              status: "thinking",
              messages: session.messages.map((message) =>
                message.id === "c-stale-approval"
                  ? { ...message, status: "thinking", approval: undefined }
                  : message,
              ),
            },
      ),
    });
    const approvalsBefore = fixture.requests.filter(
      (request) => request.method === "respond_approval",
    ).length;
    await button("允许").click();
    await page.getByText("过期审批验收", { exact: true }).waitFor({ state: "hidden" });
    await page.waitForTimeout(200);
    assert.equal(
      fixture.requests.filter((request) => request.method === "respond_approval").length,
      approvalsBefore + 1,
    );
    assert.deepEqual(alerts, []);
    await capture("expired-approval-refreshed-without-replay");
    pass("宿主明确拒绝过期审批后只重读最新会话，移除旧审批卡且不自动重复提交");

    const { sessions } = useHub.getState();
    const sample = sessions.find((session) => session.id === "switch-b");
    useHub.setState({
      sessions: [
        ...sessions,
        {
          ...sample,
          id: "history-scroll",
          name: "连续分页验收",
          messages: Array.from({ length: 80 }, (_, index) => ({
            id: `reading-${index}`,
            role: index % 2 ? "assistant" : "user",
            name: index % 2 ? "Agent" : "你",
            time: sample.created + index,
            status: "completed",
            blocks: [{ id: `reading-text-${index}`, type: "text", text: `分页阅读 ${index}` }],
          })),
        },
      ],
    });
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await open("连续分页验收");
    await page.getByText("分页阅读 79", { exact: true }).waitFor();
    fixture.holdHistory = true;
    const offsets = [];
    for (const [cursor, earliest] of [
      [55, 30],
      [30, 5],
      [5, 0],
    ]) {
      const pending = fixture.pendingHistory.length;
      assert.equal(await position(`reading-${cursor + 5}`, true), 36);
      await until(() => fixture.pendingHistory.length > pending);
      const request = fixture.pendingHistory.at(-1);
      assert.equal(request.args.before, `reading-${cursor}`);
      const anchor = `reading-${cursor + 2}`;
      const before = await position(anchor, true);
      assert.equal(before, 36);
      send({ type: "response", id: request.id, result: await dispatch(request) });
      await page.getByText(`分页阅读 ${earliest}`, { exact: true }).waitFor();
      const after = await position(anchor);
      assert(
        after !== null && Math.abs(after - before) < 3,
        JSON.stringify({ cursor, anchor, before, after }),
      );
      offsets.push({ cursor, before, after });
    }
    fixture.holdHistory = false;
    await button("加载更早的消息").waitFor({ state: "hidden" });
    await button("回到最新消息").click();
    await button("回到最新消息").waitFor({ state: "hidden" });
    pass("连续三页延迟加载时，滚动以最后停留的消息为准，最后仍可一键回到最新", { offsets });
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
