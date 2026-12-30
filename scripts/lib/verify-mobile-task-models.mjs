import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Isolated persistence and execution receipts. The mobile export, model cache,
// encrypted relay, desktop dispatcher and task client remain production code.
export function createMobileTaskModelFixture({ useHub, useTaskInbox }) {
  const task = (id, title, patch = {}) => ({
    id,
    title,
    instruction: "核对移动端任务模型配置与执行结果。",
    note: "保留附件与资源引用",
    workspaceId: "task-project",
    agentId: "codex",
    profileId: "",
    permissionMode: "ask",
    parameters: { scope: "mobile" },
    revision: 1,
    state: "pending",
    stage: "ready",
    source: { kind: "manual", id: "qa", name: "验收", eventId: id },
    projectRequired: false,
    clarificationRequired: false,
    requiredParameters: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...patch,
  });
  const fixture = {
    items: [
      task("legacy-cursor", "修复旧任务的模型配置", {
        agentId: "cursor",
        profileId: "custom-model",
        reasoningEffort: "low",
        mentionIds: ["resource:qa-guide"],
        attachments: [
          { id: "qa-file", name: "验收.txt", path: "/qa/验收.txt", size: 3, mime: "text/plain" },
        ],
      }),
      task("default-task", "直接执行默认模型任务"),
    ],
    starts: [],
    failModels: false,
    modelDelay: 80,
  };
  const page = (state, offset = 0, limit = 100) => {
    const filtered = fixture.items.filter((item) => !state || item.state === state);
    return {
      items: structuredClone(filtered.slice(offset, offset + limit)),
      total: filtered.length,
      counts: Object.fromEntries(
        ["pending", "started", "dismissed"].map((state) => [
          state,
          fixture.items.filter((item) => item.state === state).length,
        ]),
      ),
    };
  };
  const publish = () => useTaskInbox.setState({ page: page(), error: "" });
  const stored = (id) => {
    const item = fixture.items.find((item) => item.id === id);
    assert(item, `unknown fixture task ${id}`);
    return item;
  };
  fixture.native = async (command, args = {}) => {
    if (command === "task_defaults_settings") {
      if (fixture.failDefaults) throw Error("fixture task defaults temporarily unavailable");
      return {
        handled: true,
        value: { revision: 1, permissionMode: "ask", agentId: fixture.defaultAgentId },
      };
    }
    if (command === "discover_agent_models") {
      await new Promise((done) => setTimeout(done, fixture.modelDelay));
      if (fixture.failModels) throw Error("fixture model discovery unavailable");
      return {
        handled: true,
        value:
          args.agent.protocol === "acp"
            ? [
                { id: "cursor-model", name: "Cursor 原生模型", isDefault: true },
                { id: "grok-4.7-xhigh-fast", name: "Grok 4.7 Extra High Fast" },
              ]
            : [
                {
                  id: "qa-model",
                  name: "QA Model",
                  isDefault: true,
                  defaultReasoningEffort: "medium",
                  supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({
                    reasoningEffort,
                  })),
                },
                { id: "plain-model", name: "普通模型" },
              ],
      };
    }
    if (!command.startsWith("task_inbox_")) return { handled: false };
    let value;
    if (command === "task_inbox_list") value = page(args.state, args.offset, args.limit);
    else if (command === "task_inbox_get") value = stored(args.id);
    else if (command === "task_inbox_submit") {
      value = task(
        `created-${fixture.items.length}`,
        args.proposal.draft.title,
        args.proposal.draft,
      );
      value.automation ??= {
        roleMode: "specified",
        roleId: "reviewer",
        dependencies: [],
        rules: "",
      };
      fixture.items.push(value);
    } else if (command === "task_inbox_update" || command === "task_inbox_start") {
      const item = stored(args.id);
      assert.equal(item.revision, args.revision);
      if (command === "task_inbox_start" && fixture.failNextStart) {
        fixture.failNextStart = false;
        fixture.failedStart = structuredClone(args);
        throw Error("执行队列已满，请稍后重试");
      }
      // Native Draft deserialization replaces absent optional model fields with
      // None; the transport omits JavaScript undefined properties.
      Object.assign(item, { nativeModel: undefined, reasoningEffort: undefined }, args.draft, {
        revision: item.revision + 1,
      });
      if (command === "task_inbox_start") {
        assert(
          !(item.agentId === "cursor" && item.profileId),
          "incompatible model reached execution",
        );
        fixture.starts.push(structuredClone(args));
        Object.assign(item, {
          state: "started",
          stage: "running",
          sessionId: `session-${item.id}`,
        });
      }
      value = item;
    } else throw Error(`unexpected task fixture command: ${command}`);
    publish();
    return { handled: true, value: structuredClone(value) };
  };
  useHub.setState({
    detections: [
      { id: "codex", installed: true },
      { id: "cursor", installed: true },
    ],
    profiles: [
      {
        id: "custom-model",
        name: "QA 自定义模型",
        model: "qa",
        baseUrl: "https://fixture.invalid",
        protocol: "openai",
      },
    ],
    workspaces: [
      { id: "task-project", name: "验收项目", path: "/qa/project" },
      { id: "other-project", name: "另一项目", path: "/qa/other" },
    ],
    schedules: [
      {
        id: "legacy-plan",
        name: "旧计划模型修复",
        prompt: "只检查并汇报",
        workspaceId: "task-project",
        agentId: "cursor",
        profileId: "custom-model",
        permissionMode: "ask",
        frequency: "daily",
        time: "09:00",
        intervalMinutes: 60,
        enabled: false,
        nextRun: Date.now() + 86400000,
        runs: [
          {
            id: "qa-schedule-result",
            sessionId: "qa-schedule-session",
            started: Date.now() - 60000,
            status: "completed",
            result: { text: "定时计划的验收结果已保存。", files: [] },
          },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  });
  publish();
  return fixture;
}

export async function verifyMobileTaskModels({ page, fixture, smoke, useHub, output, engine }) {
  const evidence = { passed: false, engine, checks: [], screenshots: [], fixtureOnly: true };
  const pass = (name) => {
    evidence.checks.push(name);
    console.log("PASS", name);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const chooseAgent = async (name) => {
    await click("执行器");
    await page.getByRole("radio", { name, exact: true }).click();
  };
  const chooseModel = async (name) => {
    await click("选择模型");
    await click(name);
  };
  const capture = async (name) => {
    await page.screenshot({ path: join(output, `${name}-${engine}.png`) });
    evidence.screenshots.push(`${name}-${engine}.png`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  const until = async (check) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (check()) return;
      await page.waitForTimeout(50);
    }
    throw Error("mobile task model assertion timed out");
  };
  try {
    await page.getByRole("tab", { name: "任务", exact: true }).click();
    await click("调整后执行");
    assert(await button("开始执行").isDisabled());
    assert.equal(fixture.starts.length, 0);
    await click("选择模型");
    await button("Cursor 原生模型").waitFor();
    assert.equal(await button("QA 自定义模型").count(), 0);
    await capture("task-cursor-model-picker");
    await click("Cursor 原生模型");
    assert(!(await button("开始执行").isDisabled()));
    await click("保存");
    await until(() => fixture.items[0].nativeModel === "cursor-model");
    assert.equal(fixture.items[0].profileId, "");
    assert.equal(fixture.items[0].reasoningEffort, undefined);
    pass("旧 Cursor 自定义模型任务先进入调整，选择原生模型后保存并解除执行限制");

    await click("返回列表");
    await click("查看任务：修复旧任务的模型配置");
    await button("选择模型").getByText("Cursor 原生模型", { exact: true }).waitFor();
    await chooseModel("Grok 4.7 Extra High Fast");
    assert.equal(await button("思考深度").count(), 0);
    await click("保存");
    await until(() => fixture.items[0].nativeModel === "grok-4.7-xhigh-fast");
    assert.equal(fixture.items[0].reasoningEffort, undefined);
    assert(!smoke.modelRequests.some((args) => args.agentId === "cursor" && args.reasoningModel));
    await chooseModel("Cursor 原生模型");
    await click("保存");
    await until(
      () =>
        fixture.items[0].nativeModel === "cursor-model" &&
        fixture.items[0].reasoningEffort === undefined,
    );
    assert.equal(await button("思考深度").count(), 0);
    pass("Cursor 使用完整模型变体，不请求独立思考档位，切换模型清除旧深度");

    await chooseAgent("Codex");
    await button("选择模型").getByText("跟随 CLI 默认", { exact: true }).waitFor();
    await chooseModel("QA 自定义模型");
    await button("思考深度").getByText("自动", { exact: true }).waitFor();
    await click("保存");
    await until(() => fixture.items[0].profileId === "custom-model");
    assert.equal(fixture.items[0].nativeModel, undefined);
    pass("切换 Agent 清理原生模型，兼容 Agent 可选择并保存自定义模型");

    await chooseModel("QA Model");
    await click("思考深度");
    await click("思考深度：高");
    await chooseModel("普通模型");
    await button("思考深度").getByText("自动", { exact: true }).waitFor();
    await chooseModel("QA Model");
    await button("思考深度").getByText("自动", { exact: true }).waitFor();
    await click("思考深度");
    await click("思考深度：高");
    await capture("task-model-and-reasoning");
    await click("保存");
    await until(() => fixture.items[0].reasoningEffort === "high");
    assert.equal(fixture.items[0].profileId, "");
    await click("返回列表");
    await click("查看任务：修复旧任务的模型配置");
    await button("思考深度").getByText("高", { exact: true }).waitFor();
    pass("模型切换重置思考深度，重新打开任务恢复已保存的模型和高思考深度");

    await click("选择模型");
    const before = smoke.modelRequests.length;
    await click("完成模型选择");
    await click("选择模型");
    await button("QA Model").waitFor();
    assert.equal(smoke.modelRequests.length, before);
    fixture.failModels = true;
    await click("刷新模型列表");
    await page.getByRole("alert").waitFor();
    assert(await button("QA Model").isVisible());
    await capture("task-model-refresh-failure");
    fixture.failModels = false;
    await click("刷新模型列表");
    await page.getByRole("alert").waitFor({ state: "hidden" });
    pass("重复打开复用模型目录，刷新失败保留列表并可恢复");

    for (const width of [320, 393, 720]) {
      await page.setViewportSize({ width, height: 852 });
      await capture(`task-model-picker-${width}`);
      const box = await button("QA Model").boundingBox();
      assert(box.height >= 44, "model selection target must remain touchable");
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await click("完成模型选择");
    pass("320、393、720 像素宽度下模型面板无横向溢出，选项触控高度至少 44 像素");

    await click("开始执行");
    await until(() => fixture.starts.length === 1);
    assert.equal(fixture.starts[0].draft.agentId, "codex");
    assert.equal(fixture.starts[0].draft.nativeModel, "qa-model");
    assert.equal(fixture.starts[0].draft.reasoningEffort, "high");
    assert.equal(fixture.starts[0].draft.profileId, "");
    assert.deepEqual(fixture.starts[0].draft.mentionIds, ["resource:qa-guide"]);
    assert.equal(fixture.starts[0].draft.attachments[0].id, "qa-file");
    await button("查看执行会话").waitFor();
    pass("执行请求通过加密协议携带所选模型和思考深度，保留已有附件与资源引用");

    await click("返回列表");
    await click("执行");
    await until(() => fixture.starts.length === 2);
    assert.equal(fixture.starts[1].draft.nativeModel, undefined);
    assert.equal(fixture.starts[1].draft.profileId, "");
    await click("返回列表");
    await click("新建");
    await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("新建模型选择任务");
    await page.getByRole("textbox", { name: "任务说明", exact: true }).fill("核对新任务模型配置。");
    await chooseModel("QA 自定义模型");
    await click("保存");
    await until(() => fixture.items.some((item) => item.title === "新建模型选择任务"));
    assert.equal(fixture.items.at(-1).profileId, "custom-model");
    assert.equal(fixture.starts.length, 2);
    pass("默认模型任务仍可直接执行，新建任务可选择模型且保存不会自动执行");

    await click("返回列表");
    await click("新建");
    await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("重试默认角色任务");
    await page
      .getByRole("textbox", { name: "任务说明", exact: true })
      .fill("核对重试时的负责角色。");
    fixture.failNextStart = true;
    await click("开始执行");
    await page.getByText("执行队列已满，请稍后重试", { exact: true }).waitFor();
    assert.equal(fixture.failedStart.draft.automation?.roleId, "reviewer");
    await click("开始执行");
    await button("查看执行会话").waitFor();
    assert.equal(fixture.starts.length, 3);
    assert.equal(fixture.starts[2].id, fixture.failedStart.id);
    assert.deepEqual(fixture.starts[2].draft.automation, fixture.failedStart.draft.automation);
    pass("手机新建任务后首次启动失败，重试保留电脑返回的默认角色并使用同一任务");

    await click("返回列表");
    fixture.defaultAgentId = "cursor";
    await click("新建");
    await button("执行器").getByText("Cursor", { exact: true }).waitFor();
    await click("返回列表");
    fixture.failDefaults = true;
    await click("新建");
    await button("执行器").getByText("Codex", { exact: true }).waitFor();
    await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("默认设置暂时不可读");
    await page
      .getByRole("textbox", { name: "任务说明", exact: true })
      .fill("手动选择执行器并保存。");
    await chooseAgent("Cursor");
    await click("保存");
    await until(() => fixture.items.some((item) => item.title === "默认设置暂时不可读"));
    assert.equal(fixture.items.at(-1).agentId, "cursor");
    pass("新建任务读取电脑默认执行器，读取失败时仍可选择并保存执行器");

    await click("返回列表");
    await page.getByRole("tab", { name: "定时任务", exact: true }).click();
    const heading = (name) =>
      page.getByTestId("mobile-page-header").getByRole("heading", { name, exact: true });
    const listHeading = await heading("任务中心").boundingBox();
    await click("查看定时任务：旧计划模型修复");
    const planHeading = await heading("定时计划").boundingBox();
    assert.equal(await page.getByTestId("mobile-page-header").count(), 1);
    assert.equal(planHeading?.x, listHeading?.x);
    await click("查看交付");
    await heading("交付结果").waitFor();
    await page.getByText("定时计划的验收结果已保存。", { exact: true }).waitFor();
    assert.equal(await page.getByTestId("mobile-page-header").count(), 1);
    assert.equal((await heading("交付结果").boundingBox())?.x, listHeading?.x);
    await click("返回定时计划");
    await heading("定时计划").waitFor();
    await click("查看交付");
    await heading("交付结果").waitFor();
    await page.goBack();
    await heading("定时计划").waitFor();
    await page.goBack();
    await heading("任务中心").waitFor();
    await click("查看定时任务：旧计划模型修复");
    pass("任务中心、定时计划和交付结果共用一条对齐的顶部栏，箭头和浏览器返回均逐级退出");
    assert(await button("保存计划").isDisabled());
    assert(await button("立即运行").isDisabled());
    const controlFace = (locator, wrapped = false) =>
      locator.evaluate((element, wrapped) => {
        const face = wrapped ? element.firstElementChild : element;
        const box = face.getBoundingClientRect();
        return {
          height: box.height,
          center: box.top + box.height / 2,
          radius: getComputedStyle(face).borderTopLeftRadius,
          targetHeight: element.getBoundingClientRect().height,
        };
      }, wrapped);
    const name = page.getByRole("textbox", { name: "计划名称", exact: true });
    const time = page.getByRole("textbox", { name: "执行时间", exact: true });
    const frequency = await controlFace(button("执行频率"));
    const save = await controlFace(button("保存计划"), true);
    const timeFace = await controlFace(time);
    for (const face of [await controlFace(name), timeFace, frequency, save]) {
      assert.equal(face.height, 32);
      assert.equal(face.radius, save.radius);
    }
    assert.ok(save.targetHeight >= 44);
    assert.ok(Math.abs(timeFace.center - frequency.center) < 1);
    pass("定时计划名称、执行时间、选择器和保存按钮可见高度一致，保存触控高度至少 44");
    await chooseAgent("Codex");
    await button("选择模型").getByText("跟随 CLI 默认", { exact: true }).waitFor();
    await chooseModel("QA Model");
    await click("思考深度");
    await click("思考深度：高");
    await click("保存计划");
    await until(() => useHub.getState().schedules[0].reasoningEffort === "high");
    const plan = useHub.getState().schedules[0];
    assert.equal(plan.profileId, "");
    assert.equal(plan.nativeModel, "qa-model");
    assert.equal(plan.prompt, "只检查并汇报");
    assert.equal(plan.enabled, false);
    await click("返回列表");
    await click("查看定时任务：旧计划模型修复");
    await button("思考深度").getByText("高", { exact: true }).waitFor();
    await capture("schedule-model-and-reasoning");
    const scheduleFields = [
      page.getByRole("textbox", { name: "计划名称", exact: true }),
      page.getByRole("textbox", { name: "任务指令", exact: true }),
      page.getByRole("textbox", { name: "执行时间", exact: true }),
    ];
    const scheduleSelects = [
      ["执行器", "Codex"],
      ["选择模型", "QA Model"],
      ["思考深度", "高"],
      ["执行频率", "每天"],
      ["操作权限", "请求批准"],
    ];
    const readField = (locator, hasValue = false) =>
      locator.evaluate((node, hasValue) => {
        const value = hasValue ? node.querySelector('[dir="auto"]') : node;
        const { fontSize, lineHeight, color } = getComputedStyle(value);
        const { backgroundColor, borderRadius } = getComputedStyle(node);
        return {
          fontSize,
          lineHeight,
          color,
          backgroundColor,
          borderRadius,
          height: node.getBoundingClientRect().height,
        };
      }, hasValue);
    for (const [width, scheme] of [
      [320, "dark"],
      [393, "light"],
      [720, "light"],
    ]) {
      await page.setViewportSize({ width, height: 852 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(
        (value) => document.documentElement.style.colorScheme === value,
        scheme,
      );
      const field = await readField(scheduleFields[0]);
      assert.equal(field.fontSize, process.env.LUMO_MOBILE_IOS_WEB === "1" ? "16px" : "13px");
      assert.equal(field.height, 32);
      const inset = width >= 600 ? 24 : 16;
      await page.waitForFunction((expectedInset) => {
        const viewport = document.querySelector('[data-testid="mobile-app-viewport"]');
        const name = document.querySelector('input[aria-label="计划名称"]');
        return (
          viewport &&
          name &&
          name.getBoundingClientRect().left - viewport.getBoundingClientRect().left ===
            expectedInset
        );
      }, inset);
      const [viewport, name, destination, historyTitle, footerHint, save] = await Promise.all([
        page.getByTestId("mobile-app-viewport").boundingBox(),
        scheduleFields[0].boundingBox(),
        button("输出目标").boundingBox(),
        page.getByText("执行记录", { exact: true }).boundingBox(),
        page.getByText("下次执行 已暂停", { exact: true }).boundingBox(),
        button("保存计划").boundingBox(),
      ]);
      assert.equal(name.x, viewport.x + inset);
      assert.equal(name.x + name.width, viewport.x + viewport.width - inset);
      assert.equal(destination.x, name.x);
      assert.equal(destination.width, name.width);
      assert.equal(historyTitle.x, name.x);
      assert.equal(footerHint.x, name.x);
      assert.equal(save.x + save.width, name.x + name.width);
      assert.equal((await controlFace(button("保存计划"), true)).height, 32);
      assert.ok(save.height >= 44);
      for (const input of scheduleFields.slice(1)) {
        assert.deepEqual(await readField(input), field);
      }
      for (const [label, value] of scheduleSelects) {
        const trigger = button(label);
        await trigger.getByText(value, { exact: true }).waitFor();
        assert.deepEqual(await readField(trigger, true), field);
      }
      assert.equal(await page.getByTestId("mobile-page-header").count(), 1);
      await capture(`schedule-form-${width}-${scheme}`);
    }
    await scheduleFields[1].fill("核对定时计划。\n" + "记录并整理执行结果。\n".repeat(16));
    await page.waitForFunction(
      () =>
        document.querySelector('textarea[aria-label="任务指令"]').getBoundingClientRect().height ===
        144,
    );
    await scheduleFields[1].fill(plan.prompt);
    await page.waitForFunction(
      () =>
        document.querySelector('textarea[aria-label="任务指令"]').getBoundingClientRect().height ===
        32,
    );
    await page.setViewportSize({ width: 393, height: 852 });
    pass("定时计划表单、执行记录和底部操作对齐，单行控件为 32 像素，多行指令可撑开并收回");
    pass("定时计划支持修正旧配置、选择模型与思考深度，保存和重开均保留设置");

    await click("执行频率");
    await page.getByRole("radio", { name: "每周", exact: true }).click();
    const monday = page.getByRole("checkbox", { name: "星期一", exact: true });
    assert.equal((await monday.boundingBox()).height, 32);
    const mondayWasChecked = await monday.getAttribute("aria-checked");
    await monday.click();
    assert.notEqual(await monday.getAttribute("aria-checked"), mondayWasChecked);
    await click("返回列表");
    await click("查看定时任务：旧计划模型修复");

    fixture.modelDelay = 600;
    await click("执行项目");
    await page.getByRole("radio", { name: "另一项目", exact: true }).click();
    await chooseAgent("Cursor");
    await click("选择模型");
    await button("Cursor 原生模型").waitFor();
    assert.equal(await button("QA Model").count(), 0);
    assert.equal(await button("QA 自定义模型").count(), 0);
    await click("跟随 CLI 默认");
    await click("保存计划");
    await until(() => useHub.getState().schedules[0].agentId === "cursor");
    assert.equal(useHub.getState().schedules[0].nativeModel, undefined);
    assert.equal(useHub.getState().schedules[0].reasoningEffort, undefined);
    assert.equal(useHub.getState().schedules[0].profileId, "");
    pass("读取模型时切换项目和 Agent，迟到的旧列表不会串入，旧模型与思考深度清除");
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error);
    await capture("task-model-failure");
    throw error;
  } finally {
    await writeFile(join(output, `task-models-${engine}.json`), JSON.stringify(evidence, null, 2));
  }
}
