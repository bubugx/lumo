import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createMobileMessageStatusFixture(useHub, useTaskInbox) {
  const failure =
    "模型服务连接失败，连续 2 分钟重连未恢复进展，本轮已停止。已保留文件和执行记录；请检查模型服务或切换可用配置后继续。不会自动重跑工具或写入。";
  const message = (id, text, role = "assistant", extra = {}) => ({
    id,
    role,
    name: role === "user" ? "你" : "Codex",
    time: Date.now(),
    status: "completed",
    blocks: [{ id: `${id}-text`, type: "text", text }],
    ...extra,
  });
  const base = (id, name, status, messages) => ({
    id,
    name,
    renamed: true,
    agentId: "codex",
    workspaceId: "message-ui-project",
    profileId: "",
    mode: "single",
    permissionMode: "ask",
    status,
    nativeIds: {},
    roleIds: [],
    created: Date.now(),
    messages,
  });
  const error = message("ui-diagnostic", failure, "assistant", {
    status: "error",
    sendError: failure,
  });
  const longName = "reference-".repeat(24) + "end";
  const review = {
    id: "ui-task",
    sessionId: "ui-review",
    state: "started",
    stage: "review",
    runId: "ui-review-run",
    executionStatus: "completed",
    executionLinked: true,
  };
  useTaskInbox.setState({
    page: { items: [review], total: 1, counts: { started: 1, pending: 0, dismissed: 0 } },
  });
  useHub.setState({
    scan: async () => {},
    libraryRoot: "/qa",
    workspaces: [{ id: "message-ui-project", name: "Lumo", path: "/qa" }],
    resources: [
      { id: "ui-skill", name: "unslop", kind: "skill", path: "/qa/unslop/SKILL.md", content: "" },
      { id: "ui-guide", name: "架构 说明", kind: "knowledge", path: "/qa/guide.md", content: "" },
    ],
    sessions: [
      base("ui-error", "修复加载图标与拖动边线", "error", [
        message("ui-question", "让加载提示融入页面背景，使用 @unslop 检查细节。", "user", {
          mentionIds: ["resource:ui-skill"],
          status: "error",
        }),
        {
          ...error,
          sendError: undefined,
          blocks: [
            { id: "ui-partial", type: "text", text: "已调整加载提示的布局，并保留当前文件改动。" },
            {
              id: "ui-process",
              type: "tool",
              text: '{"command":"pnpm check","output":"检查通过"}',
              status: "completed",
            },
            ...error.blocks,
          ],
        },
        // Older clients appended this second error after the Agent message.
        // Recovery must render one diagnostic while retaining stored history.
        message("ui-duplicate-lumo", failure, "system", {
          name: "Lumo",
          status: "error",
          sendError: failure,
        }),
      ]),
      base("ui-running", "继续检查移动端布局", "thinking", [error]),
      base("ui-approval", "等待目录访问授权", "approval", [error]),
      base("ui-review", "等待审核交付结果", "completed", [
        message("ui-delivery", "请审核交付结果", "assistant", { runId: review.runId }),
      ]),
      base("ui-completed", "已完成的样式调整", "completed", [
        error,
        message("ui-success", "调整已完成"),
      ]),
      base("ui-agent-brand", "Agent 图标验收", "completed", [
        message("ui-old-codex", "已有 Codex 回复"),
        message("ui-claude", "Claude Code 回复", "assistant", {
          agentId: "claude",
          name: "Claude Code",
        }),
        message("ui-custom-agent", "自定义 Agent 回复", "assistant", {
          agentId: "qa-custom-agent",
          name: "自定义 Agent",
        }),
      ]),
      base("ui-unavailable", "暂未同步的执行结果", "completed", [
        message("ui-unavailable-result", "重试后可查看的完整交付。"),
      ]),
      base("ui-idle-error", "消息发送失败", "idle", [
        message("ui-send-failed", "检查项目", "user", {
          status: "error",
          sendError: "电脑暂时无法接收，请重试。",
        }),
      ]),
      base("ui-pending-record", "异常停止后保存记录", "thinking", [
        message("ui-pending-user", "检查异常停止后的记录保存", "user"),
        message("ui-pending-agent", "异常发生前已经输出的阶段成果。", "assistant", {
          status: "thinking",
          blocks: [
            { id: "ui-pending-body", type: "text", text: "异常发生前已经输出的阶段成果。" },
            {
              id: "ui-pending-tool",
              type: "tool",
              status: "running",
              text: '{"command":"pnpm check"}',
            },
          ],
          agentHealth: {
            state: "stopped_pending_record",
            detail: "执行输出积压超过本机处理队列容量，执行器已停止，等待保存终态。",
            at: Date.now(),
            idleMs: 0,
          },
        }),
      ]),
      base("ui-edges", "引用内容与换行", "completed", [
        message(
          "ui-edge-question",
          "参考 @架构 说明进行实现，检查 @设计 说明.md 和 @src/，历史引用 @old-skill。\n\n保持 user@example.com、`@literal`、@scope/package、[@link](https://example.com) 不变。\n\n**@strong**\n\n- @list\n\n```text\n@code\n```",
          "user",
          { mentionIds: ["resource:ui-guide", "file:/qa/设计 说明.md", "directory:/qa/src/"] },
        ),
        message("ui-edge-answer", "Agent 正文中的 @assistant 保持原样。"),
        message("ui-long", "长引用 @" + longName, "user"),
      ]),
      base(
        "ui-queue-delivery",
        "验证排队消息交接",
        "thinking",
        Array.from({ length: 25 }, (_, index) =>
          message(`ui-queue-history-${index}`, `已有会话消息 ${index}`),
        ),
      ),
    ],
  });
  return { failure, message, longName, review, useTaskInbox };
}

export async function verifyMobileMessageStatus({
  page,
  fixture,
  useHub,
  dispatch,
  send,
  output,
  engine,
}) {
  const result = { passed: false, engine, fixtureOnly: true, checks: [] };
  const pass = (name, data) => {
    result.checks.push({ name, ...data });
    console.log("PASS", name);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const drawer = page.getByRole("dialog", { name: "会话列表", exact: true });
  const row = (name) => button(`打开会话：${name}`);
  const indicator = (name, kind) => row(name).getByTestId(`task-indicator-${kind}`);
  const open = async (name) => {
    await button("切换会话").click();
    await row(name).click();
    await drawer.waitFor({ state: "hidden" });
  };
  const description = (name) =>
    row(name).evaluate(
      (node) => document.getElementById(node.getAttribute("aria-describedby"))?.textContent,
    );
  const shot = (name) => page.screenshot({ path: join(output, `${name}-${engine}.png`) });
  const update = async (status, reply) => {
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "ui-error"
          ? session
          : {
              ...session,
              status,
              ...(reply ? { messages: [...session.messages, fixture.message(...reply)] } : {}),
            },
      ),
    });
    const snapshot = await dispatch({ type: "request", method: "snapshot" });
    send({ type: "snapshot", result: snapshot });
    return snapshot.sessions.find((session) => session.id === "ui-error").result?.id;
  };
  const tag = (name) => page.getByLabel(`内容引用：${name}`, { exact: true });
  try {
    await open("Agent 图标验收");
    for (const [messageId, filename] of [
      ["ui-old-codex", "codex.png"],
      ["ui-claude", "claude.png"],
    ]) {
      const message = page.locator(`#conversation-message-${messageId}`);
      const mark = message.getByTestId("mobile-agent-logo");
      await mark.waitFor();
      const img = mark.locator("img");
      await img.waitFor({ state: "attached" });
      await page.waitForFunction(
        (id) =>
          document
            .getElementById(`conversation-message-${id}`)
            ?.querySelector('[data-testid="mobile-agent-logo"] img')?.naturalWidth > 0,
        messageId,
      );
      const source = await img.evaluate((image) => image.currentSrc || image.src);
      const response = await page.request.get(source);
      assert(response.ok(), source);
      assert.deepEqual(
        await response.body(),
        await readFile(
          new URL(`../../apps/desktop/public/agent-logos/${filename}`, import.meta.url),
        ),
      );
      assert.equal(await message.getByTestId("mobile-agent-fallback").count(), 0);
    }
    const custom = page.locator("#conversation-message-ui-custom-agent");
    await custom.getByTestId("mobile-agent-fallback").waitFor();
    assert.equal(await custom.getByTestId("mobile-agent-logo").count(), 0);
    pass("历史 Codex 和 Claude Code 回复使用桌面端品牌资源，自定义 Agent 使用兜底图标");
    const unavailable = "暂未同步的执行结果";
    fixture.unavailableSession = "ui-unavailable";
    await open(unavailable);
    await page.getByText(/验收会话暂时无法读取/).waitFor();
    await open(unavailable);
    await button("切换会话").click();
    await row(unavailable).waitFor();
    assert.equal(await indicator(unavailable, "completed").count(), 1);
    assert.equal(
      useHub.getState().sessions.find((session) => session.id === "ui-unavailable").viewedResultId,
      undefined,
    );
    fixture.unavailableSession = undefined;
    await row(unavailable).click();
    await drawer.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /^重新同步/ }).click();
    await page.getByText("重试后可查看的完整交付。", { exact: true }).waitFor();
    await button("切换会话").click();
    await indicator(unavailable, "completed").waitFor({ state: "hidden" });
    pass("会话详情读取失败时重复打开保留未读结果，同步成功后清除绿点");
    await button("打开会话：修复加载图标与拖动边线").waitFor();
    assert.match(await description("修复加载图标与拖动边线"), /执行异常/);
    assert.match(await description("消息发送失败"), /执行异常/);
    assert.match(await description("继续检查移动端布局"), /执行中/);
    assert.match(await description("等待目录访问授权"), /待授权/);
    assert.doesNotMatch(await description("已完成的样式调整"), /执行异常/);
    assert.match(await description("已完成的样式调整"), /执行成功/);
    await indicator("继续检查移动端布局", "running")
      .getByRole("progressbar", { includeHidden: true })
      .waitFor();
    await indicator("等待目录访问授权", "approval").waitFor();
    await indicator("等待审核交付结果", "review").waitFor();
    assert.match(await description("等待审核交付结果"), /待审核/);
    await indicator("修复加载图标与拖动边线", "error").waitFor();
    await indicator("已完成的样式调整", "completed").waitFor();
    await page.waitForFunction(
      () =>
        Math.abs(
          document.querySelector('[role="dialog"][aria-label="会话列表"]').getBoundingClientRect()
            .left,
        ) < 0.5,
    );
    await shot("mobile-session-status");
    pass("执行中显示加载动画，待授权显示黄点，成功显示绿点，执行异常和发送失败显示红点");
    await button("打开会话：修复加载图标与拖动边线").click();
    await drawer.waitFor({ state: "hidden" });
    const notice = page.getByRole("alert").filter({ hasText: "执行异常" });
    await notice.waitFor();
    const diagnostic = page.getByText(fixture.failure, { exact: true });
    assert.equal(await diagnostic.count(), 1);
    assert.equal(await page.getByRole("alert").count(), 1);
    const size = await diagnostic.evaluate((node) => getComputedStyle(node).fontSize);
    assert.equal(size, "13px");
    await page.getByText("已调整加载提示的布局，并保留当前文件改动。", { exact: true }).waitFor();
    const viewedOnMobile = () =>
      useHub.getState().sessions.find((session) => session.id === "ui-error")?.viewedResultId;
    const waitForViewedOnMobile = async (resultId) => {
      const viewed = () => (resultId ? viewedOnMobile() === resultId : !!viewedOnMobile());
      if (viewed()) return;
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          unsubscribe();
          reject(Error("宿主未收到手机已查看回执"));
        }, 5000);
        const unsubscribe = useHub.subscribe(() => {
          if (!viewed()) return;
          clearTimeout(timeout);
          unsubscribe();
          resolve();
        });
      });
    };
    await waitForViewedOnMobile();
    assert.equal(await tag("unslop").count(), 1);
    await shot("mobile-message-error");
    pass("历史 Agent 与 Lumo 同文错误只保留一处提示，正文和执行过程保留", { fontSize: size });
    await button("执行过程，共 1 项").click();
    await button("执行过程，共 1 项").click();
    await button("切换会话").click();
    await row("修复加载图标与拖动边线").waitFor();
    assert.equal(await indicator("修复加载图标与拖动边线", "error").count(), 0);
    assert.equal(await indicator("消息发送失败", "error").count(), 1);
    assert.equal(useHub.getState().markSessionViewed("ui-idle-error"), true);
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await indicator("消息发送失败", "error").waitFor({ state: "hidden" });
    pass("手机查看后宿主记录本轮结果，宿主查看后已打开的手机列表同步清除红点");
    await button("搜索会话").click();
    await page.getByRole("textbox", { name: "搜索会话", exact: true }).fill("已完成的样式调整");
    await indicator("已完成的样式调整", "completed").tap();
    await page.getByText("调整已完成", { exact: true }).waitFor();
    await page.reload();
    await button("切换会话").click();
    await row("已完成的样式调整").waitFor();
    assert.equal(await indicator("已完成的样式调整", "completed").count(), 0);
    assert.equal(await indicator("修复加载图标与拖动边线", "error").count(), 0);
    await indicator("等待目录访问授权", "approval").tap();
    await drawer.waitFor({ state: "hidden" });
    await button("切换会话").click();
    await indicator("等待目录访问授权", "approval").waitFor();
    await page.waitForFunction(
      () =>
        Math.abs(
          document.querySelector('[role="dialog"][aria-label="会话列表"]').getBoundingClientRect()
            .left,
        ) < 0.5,
    );
    await shot("mobile-session-status-viewed");
    const inbox = fixture.useTaskInbox.getState().page;
    fixture.useTaskInbox.setState({
      page: { ...inbox, items: [{ ...fixture.review, stage: "done" }] },
    });
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
    await indicator("等待审核交付结果", "completed").waitFor();
    pass("关联任务待审核时会话显示黄点，验收后同步转为绿点");
    await row("修复加载图标与拖动边线").click();
    await drawer.waitFor({ state: "hidden" });
    pass("从列表和搜索打开会话后只清除本次红绿点，刷新重连后保持，待授权黄点保留");
    for (const [status, label] of [
      ["thinking", "执行中"],
      ["approval", "待授权"],
    ]) {
      await update(status);
      await button("切换会话").click();
      await page.waitForFunction(
        ({ expected }) => {
          const node = document.querySelector('[aria-label="打开会话：修复加载图标与拖动边线"]');
          const text =
            document.getElementById(node?.getAttribute("aria-describedby"))?.textContent || "";
          return text.includes(expected);
        },
        { expected: label },
      );
      assert.doesNotMatch(await description("修复加载图标与拖动边线"), /执行异常/);
      await button("打开会话：修复加载图标与拖动边线").click();
      await drawer.waitFor({ state: "hidden" });
    }
    const sessionName = "修复加载图标与拖动边线";
    const completedInView = await update("completed", ["ui-recovered", "已恢复执行并完成检查。"]);
    await page.getByText("已恢复执行并完成检查。", { exact: true }).waitFor();
    await open("等待目录访问授权");
    await button("切换会话").click();
    await row(sessionName).waitFor();
    assert.equal(
      await indicator(sessionName, "completed").count(),
      0,
      "当前会话切走后无需再点开清除绿点",
    );
    await waitForViewedOnMobile(completedInView);

    await update("thinking");
    const completedElsewhere = await update("completed", ["ui-next-run", "后台复核已完成。"]);
    await indicator(sessionName, "completed").waitFor();
    assert.equal(viewedOnMobile(), completedInView);
    await row(sessionName).click();
    await drawer.waitFor({ state: "hidden" });
    await page.getByText("后台复核已完成。", { exact: true }).waitFor();
    await waitForViewedOnMobile(completedElsewhere);
    pass("当前会话收到完成结果后切走即清除绿点，另一轮在别的会话期间完成仍提示未读");
    await open("异常停止后保存记录");
    const pendingRecord = page.getByRole("status").filter({ hasText: "已停止，等待保存记录" });
    await pendingRecord.waitFor();
    await page.getByText(/· 保存记录中$/).waitFor();
    assert.equal(await pendingRecord.count(), 1);
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(await page.getByRole("progressbar").count(), 0);
    await page.getByText("异常发生前已经输出的阶段成果。", { exact: true }).waitFor();
    await shot("mobile-stopped-pending-record");
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== "ui-pending-record"
          ? session
          : {
              ...session,
              status: "error",
              messages: session.messages.map((row) =>
                row.id !== "ui-pending-agent"
                  ? row
                  : {
                      ...row,
                      status: "error",
                      sendError: fixture.failure,
                      blocks: [
                        ...row.blocks,
                        { id: "ui-pending-failure", type: "text", text: fixture.failure },
                      ],
                    },
              ),
            },
      ),
    });
    send({
      type: "snapshot",
      result: await dispatch({
        type: "request",
        method: "snapshot",
        args: { sessionId: "ui-pending-record" },
      }),
    });
    await pendingRecord.waitFor({ state: "hidden" });
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("alert").count(), 1);
    assert.equal(await page.getByText(fixture.failure, { exact: true }).count(), 1);
    assert.equal(await page.getByRole("progressbar").count(), 0);
    await page.getByText("异常发生前已经输出的阶段成果。", { exact: true }).waitFor();
    pass("异常停止等待落盘时保留阶段成果，终态到达后只显示一处错误");
    await open("引用内容与换行");
    await tag("架构 说明").waitFor();
    for (const name of [
      "架构 说明",
      "设计 说明.md",
      "src/",
      "old-skill",
      "strong",
      "list",
      fixture.longName,
    ])
      assert.equal(await tag(name).count(), 1, name);
    for (const name of ["example.com", "literal", "scope", "link", "code", "assistant"])
      assert.equal(await tag(name).count(), 0, name);
    for (const width of [393, 320]) {
      await page.setViewportSize({ width, height: 852 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const bounds = await tag(fixture.longName).boundingBox();
      assert(
        bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
        JSON.stringify(bounds),
      );
      await shot(`mobile-reference-tags-${width}`);
    }
    pass(
      "中文、空格、文件和目录引用正确分段；邮箱、代码、链接及 Agent 正文保持原样；320px 长引用无横向溢出",
    );
    await page.setViewportSize({ width: 393, height: 852 });
    await page.reload();
    await tag("架构 说明").waitFor();
    pass("刷新重连后，引用标签保留");

    await open("验证排队消息交接");
    const text = "请继续核对刚才的启动问题。";
    await page.getByRole("textbox", { name: "任务消息", exact: true }).fill(text);
    await button("发送消息").click();
    await button("待执行任务队列").click();
    await button(`编辑待执行任务：${text}`).waitFor();
    const session = useHub.getState().sessions.find(({ id }) => id === "ui-queue-delivery");
    const [user] = session.queuedMessages;
    assert.equal(user.blocks[0].text, text);
    const reply = (id, body) => {
      const message = fixture.message(id, body);
      return {
        ...message,
        blocks: [
          ...message.blocks,
          ...Array.from({ length: 130 }, (_, index) => ({
            id: `${id}-tool-${index}`,
            type: "tool",
            status: "completed",
            text: "排查记录".repeat(131),
          })),
        ],
      };
    };
    const first = reply("ui-queue-first", "已收到刚才排队的消息。");
    const second = reply("ui-queue-second", "已完成本轮排查。");
    useHub.setState({
      sessions: useHub.getState().sessions.map((item) =>
        item.id === session.id
          ? {
              ...item,
              status: "completed",
              queuedMessages: [],
              messages: [...item.messages, user, first, second],
            }
          : item,
      ),
    });
    send({
      type: "snapshot",
      result: await dispatch({
        type: "request",
        method: "snapshot",
        args: { sessionId: session.id },
      }),
    });
    const history = page.getByTestId("conversation-message-history");
    await history.getByText(second.blocks[0].text, { exact: true }).waitFor();
    assert.equal(
      await history.getByText(text, { exact: true }).count(),
      1,
      "用户消息应存在于会话中",
    );
    const order = await history
      .locator('[id^="conversation-message-"]')
      .evaluateAll((rows) => rows.map((row) => row.id.slice("conversation-message-".length)));
    assert.deepEqual(order.slice(-3), [user.id, first.id, second.id]);
    await shot("mobile-user-message-with-tool-heavy-replies");
    pass("排队消息开始执行后，在大体量工具回执下仍与两条回复按顺序显示");
    result.passed = true;
  } catch (error) {
    await shot("mobile-message-status-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, `mobile-message-status-${engine}.json`),
      JSON.stringify(result, null, 2),
    );
  }
}
