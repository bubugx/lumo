import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createMobileSessionPinFixture(useHub) {
  const now = Date.now();
  const names = {
    running: "项目一正在执行的普通会话",
    project: "项目二的置顶会话",
    free: "未关联项目的置顶会话",
    pinnedRunning: "项目一正在执行的置顶会话",
    normal: "项目二的普通会话",
    pinnedProject: "置顶项目中的普通会话",
    archived: "已归档的置顶会话",
  };
  const session = (id, workspaceId, extra = {}) => ({
    id,
    name: names[id],
    renamed: true,
    agentId: "codex",
    workspaceId,
    profileId: "",
    mode: "single",
    permissionMode: "ask",
    status: "completed",
    nativeIds: {},
    roleIds: [],
    created: now,
    messages: [
      {
        id: `${id}-message`,
        role: "assistant",
        name: "Codex",
        time: now,
        status: "completed",
        blocks: [{ id: `${id}-text`, type: "text", text: "移动端置顶回归样例" }],
      },
    ],
    ...extra,
  });
  useHub.setState({
    scan: async () => {},
    workspaces: [
      { id: "alpha", name: "项目一", path: "/qa/alpha" },
      { id: "beta", name: "项目二", path: "/qa/beta" },
      { id: "pinned-project", name: "置顶项目", path: "/qa/pinned", pinnedAt: now - 1000 },
    ],
    sessions: [
      session("running", "alpha", { status: "thinking" }),
      session("normal", "beta"),
      session("project", "beta", { pinnedAt: now - 5000 }),
      session("free", "", { pinnedAt: now - 1000 }),
      session("pinnedRunning", "alpha", { status: "thinking", pinnedAt: now - 3000 }),
      session("pinnedProject", "pinned-project"),
      session("archived", "alpha", { archivedAt: now, pinnedAt: now }),
    ],
  });
  return { names };
}

export async function verifyMobileSessionPins({
  page,
  fixture,
  useHub,
  dispatch,
  send,
  output,
  engine,
}) {
  const { names } = fixture;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const drawer = page.getByRole("dialog", { name: "会话列表", exact: true });
  const result = { passed: false, engine, localRelay: true, checks: [] };
  const pass = (name) => {
    result.checks.push(name);
    console.log("PASS", name);
  };
  const shot = (name) => page.screenshot({ path: join(output, `${name}-${engine}.png`) });
  const waitOrder = (scope, expected, exact = false) =>
    page.waitForFunction(
      ({ scope, expected, exact }) => {
        const root =
          scope === "drawer"
            ? document.querySelector('[role="dialog"][aria-label="会话列表"]')
            : document;
        const names = [
          ...(root?.querySelectorAll('[role="button"][aria-label^="打开会话："]') || []),
        ]
          .filter((el) => el.getClientRects().length && !el.closest('[aria-hidden="true"]'))
          .map((el) => el.getAttribute("aria-label").replace("打开会话：", ""));
        return (
          (exact ? names.length === expected.length : names.length >= expected.length) &&
          expected.every((name, index) => names[index] === name)
        );
      },
      { scope, expected, exact },
    );
  const groupName = (name) =>
    button(`打开会话：${name}`).evaluate(
      (el) => el.parentElement.parentElement.querySelector('[role="heading"]')?.textContent,
    );
  const manage = async (name, action) => {
    await drawer.getByRole("button", { name: `管理会话：${name}`, exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "编辑会话", exact: true });
    await sheet.getByRole("button", { name: action, exact: true }).click();
    await sheet.waitFor({ state: "hidden" });
    await drawer.waitFor();
  };
  const desktopPin = async (id) => {
    await dispatch({
      type: "request",
      method: "manage_session",
      args: { sessionId: id, action: "pin" },
    });
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
  };
  try {
    await button("切换会话").click();
    await waitOrder("drawer", [names.free, names.pinnedRunning, names.project]);
    assert.equal(await drawer.getByRole("heading").first().textContent(), "会话");
    assert.equal(await groupName(names.free), "置顶会话");
    assert.equal(await groupName(names.pinnedRunning), "置顶会话");
    assert.equal(await groupName(names.project), "置顶会话");
    assert.equal(await button(`打开会话：${names.archived}`).count(), 0);
    for (const name of [names.free, names.pinnedRunning, names.project])
      assert.equal(await button(`打开会话：${name}`).count(), 1);
    await page.waitForFunction(
      () =>
        Math.abs(
          document.querySelector('[role="dialog"][aria-label="会话列表"]').getBoundingClientRect()
            .left,
        ) < 0.5,
    );
    await shot("mobile-pinned-sessions");
    pass(
      "来自不同项目及未关联项目的置顶会话统一排在顶部，按置顶时间排序，不被执行中会话或置顶项目挤下，也不重复出现",
    );

    await manage(names.free, "取消置顶");
    await waitOrder("drawer", [names.pinnedRunning, names.project]);
    assert.equal(await groupName(names.free), "未关联项目");
    assert.equal(await button(`打开会话：${names.free}`).count(), 1);
    await manage(names.free, "置顶会话");
    await waitOrder("drawer", [names.free, names.pinnedRunning, names.project]);
    assert(useHub.getState().sessions.find((session) => session.id === "free").pinnedAt);
    await manage(names.project, "取消置顶");
    await waitOrder("drawer", [names.free, names.pinnedRunning]);
    assert.equal(await groupName(names.project), "项目二");
    await manage(names.project, "置顶会话");
    await waitOrder("drawer", [names.project, names.free, names.pinnedRunning]);
    pass("手机取消置顶后回到原项目或未关联项目，重新置顶立即回到顶部，且状态写回电脑");

    await desktopPin("normal");
    await waitOrder("drawer", [names.normal, names.project, names.free, names.pinnedRunning]);
    pass("电脑端更新置顶后，经加密同步立即更新手机列表");
    await drawer.getByRole("button", { name: "进行中", exact: true }).click();
    await waitOrder("drawer", [names.pinnedRunning, names.running], true);
    await drawer.getByRole("button", { name: "已归档", exact: true }).click();
    await waitOrder("drawer", [names.archived], true);
    await drawer.getByRole("button", { name: "全部", exact: true }).click();
    await waitOrder("drawer", [names.normal, names.project, names.free, names.pinnedRunning]);
    pass("全部、进行中和已归档筛选保持正确，置顶不会混入筛选外的会话");

    await page.reload();
    await button("切换会话").click();
    await waitOrder("drawer", [names.normal, names.project, names.free, names.pinnedRunning]);
    await page.waitForFunction(
      () =>
        Math.abs(
          document.querySelector('[role="dialog"][aria-label="会话列表"]').getBoundingClientRect()
            .left,
        ) < 0.5,
    );
    await page.setViewportSize({ width: 320, height: 667 });
    await page.waitForFunction(
      () =>
        innerWidth === 320 &&
        Math.abs(
          document.querySelector('[role="dialog"][aria-label="会话列表"]').getBoundingClientRect()
            .left,
        ) < 0.5,
    );
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await shot("mobile-pinned-sessions-320");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 393, height: 852 });
    pass("刷新重连后置顶顺序保留，320px 窄屏无横向溢出");

    await drawer.getByRole("button", { name: "搜索会话", exact: true }).click();
    const search = page.getByRole("textbox", { name: "搜索会话", exact: true });
    await search.fill("项目二");
    await waitOrder("search", [names.normal, names.project], true);
    assert.equal(await groupName(names.normal), "置顶会话");
    await shot("mobile-pinned-search");
    await desktopPin("normal");
    await waitOrder("search", [names.project, names.normal], true);
    assert.equal(await groupName(names.normal), "项目二");
    pass("搜索结果复用置顶排序，取消置顶后回归原项目，查询条件保持不变");

    for (const id of ["project", "free", "pinnedRunning"]) await desktopPin(id);
    await search.fill("项目二");
    await waitOrder("search", [names.normal, names.project], true);
    assert.equal(await page.getByRole("heading", { name: "置顶会话", exact: true }).count(), 0);
    pass("取消当前结果中的全部置顶后，空置顶分组自动隐藏");
    result.passed = true;
  } catch (error) {
    await shot("mobile-pinned-failure");
    throw error;
  } finally {
    await writeFile(
      join(output, `mobile-session-pins-${engine}.json`),
      JSON.stringify(result, null, 2),
    );
  }
}
