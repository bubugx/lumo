async function verifyContinuation({
  state,
  until,
  check,
  capture,
  input,
  project,
  newDirectory,
  editDirectory,
}) {
  const lookup = (id) => state().sessions.find((session) => session.id === id);
  const inbox = async () => (await call("task_inbox_list", { offset: 0, limit: 100 })).items;
  const tasksFor = async (id) => (await inbox()).filter((item) => item.source.id === `lumo:${id}`);
  const receipts = async (id) => (await call("lumo_work_list", { parentId: id })).items;
  const visible = (node) => node && node.getClientRects().length;
  const button = (label, root = document) =>
    Array.from(root.querySelectorAll("button")).find(
      (node) =>
        visible(node) &&
        !node.disabled &&
        (node.textContent.trim() === label || node.getAttribute("aria-label") === label),
    );
  const click = async (label, root = document) => {
    await until(() => button(label, root), label);
    button(label, root).click();
  };
  const completedReply = (id, text) =>
    lookup(id)?.messages.find(
      (message) =>
        message.role === "assistant" &&
        message.status === "completed" &&
        message.blocks.some((block) => block.text?.includes(text)),
    );
  const send = async (text) => {
    const parent = state().newSession("single", "", { kind: "lumo" });
    await state().save();
    return { parent, pending: state().send(text) };
  };
  const nodeContaining = (selector, content) =>
    Array.from(document.querySelectorAll(selector)).find(
      (node) => visible(node) && node.textContent.includes(content),
    );

  const secondary = { id: "qa-other-project", name: "其他项目", path: editDirectory };
  const missing = { id: "qa-no-directory", name: "待关联目录的项目", path: project, roots: [] };
  state().update({
    workspaces: [...state().workspaces, secondary, missing],
    activityFloatEnabled: true,
    lumoSettings: { permissionMode: "full", confirmDispatch: false },
  });
  const fixtures = [
    ["qa-project", "验收候选 · 登录修复"],
    ["qa-project", "验收候选 · 导出工作"],
    [secondary.id, "验收候选 · 其他项目的登录修复"],
  ].map(([workspace, name]) => {
    const session = state().newSession("single", workspace, { activate: false });
    state().update({
      sessions: state().sessions.map((entry) =>
        entry.id === session.id ? { ...entry, name, renamed: true } : entry,
      ),
    });
    return session.id;
  });
  const reuse = await send("LUMO_QA_CONTINUATION_LOOKUP：请接着验收项目之前的登录修复会话工作。");
  await reuse.pending;
  await until(() => completedReply(reuse.parent.id, "REUSED_EXISTING"), "从多个候选复用正确会话");
  await until(() => completedReply(fixtures[0], "原会话续接完成"), "原会话收到补充并执行");
  check(
    lookup(fixtures[1]).messages.length === 0 && lookup(fixtures[2]).messages.length === 0,
    "其他候选收到了补充指令",
  );
  check((await inbox()).length === 0, "续接普通会话额外创建了任务");

  const setups = [];
  for (const scenario of ["CANCEL", "NEW", "EDIT"]) {
    const setup = await send(
      `LUMO_QA_CONTINUATION_SETUP_${scenario}：请按当前原请求继续项目工作。`,
    );
    await until(
      () => nodeContaining(".concierge-approval", "关联项目工作目录"),
      "原会话显示项目配置卡",
    );
    check((await tasksFor(setup.parent.id)).length === 0, "项目配置前已有任务派发");
    if (scenario === "CANCEL") {
      await click("取消本次配置");
      await setup.pending;
      await until(() => completedReply(setup.parent.id, "SETUP_CANCELLED"), "取消后返回原会话");
      check((await tasksFor(setup.parent.id)).length === 0, "取消项目配置后创建了任务");
      continue;
    }
    const editing = scenario === "EDIT";
    await click(editing ? "关联目录" : "创建项目并关联目录");
    await until(
      () => document.querySelector(".project-editor form"),
      "项目配置卡打开现有项目编辑器",
    );
    const form = document.querySelector(".project-editor form");
    check(
      form.querySelector('input[aria-label="项目名称"]').value ===
        (editing ? missing.name : "对话创建的项目"),
      "项目名称未正确传到编辑器",
    );
    check(form.querySelector('button[type="submit"]').disabled, "项目工作允许无关联目录保存");
    if (!editing) await capture("project-setup");
    const directory = editing ? editDirectory : newDirectory;
    const file = new File([], "project-directory");
    Object.defineProperty(file, "path", { value: directory });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    form
      .querySelector(".project-editor-drop")
      .dispatchEvent(
        new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }),
      );
    await until(
      () => form.querySelector(".project-editor-path")?.textContent === directory,
      "工作目录通过原生路径检查",
    );
    await click(editing ? "保存修改" : "创建项目", form);
    await setup.pending;
    await until(() => completedReply(setup.parent.id, "SETUP_CONTINUED"), "保存后直接接续原请求");
    await until(() => completedReply(setup.parent.id, "CONTINUATION_RESULT"), "项目原任务执行完毕");
    const task = (await tasksFor(setup.parent.id))[0];
    const workspace = state().workspaces.find((item) => item.id === task.workspaceId);
    check(
      workspace?.roots?.[0].path === directory && (!editing || workspace.id === missing.id),
      "任务使用了其他项目目录",
    );
    check(
      lookup(setup.parent.id).messages.filter((m) => m.role === "user" && !m.lumoGoalId).length ===
        1,
      "项目保存后重复提交了用户请求",
    );
    setups.push({
      parentId: setup.parent.id,
      taskId: task.id,
      workspaceId: workspace.id,
      directory,
    });
  }

  let teamParentId;
  for (const approve of [false, true]) {
    const attempt = await send(
      `LUMO_QA_CONTINUATION_TEAM_${approve ? "ALLOW" : "DENY"}：安排一个角色实施，另一个角色独立复核。`,
    );
    await until(
      () => nodeContaining(".concierge-approval", "等待 完成实施"),
      "确认卡显示整套团队分工及依赖",
    );
    const plan = nodeContaining(".concierge-approval", "独立复核");
    check(
      plan.textContent.includes("项目评审") && plan.textContent.includes("复核记录"),
      "方案缺少真实角色或交付要求",
    );
    check(
      (await call("host_team_list")).length === 0 &&
        (await receipts(attempt.parent.id)).length === 0,
      "用户确认前已开始团队执行",
    );
    if (approve) await capture("team-plan");
    await click(approve ? "确认并启动团队" : "拒绝方案", plan);
    await attempt.pending;
    if (!approve) {
      await until(() => completedReply(attempt.parent.id, "TEAM_DENIED"), "拒绝团队方案回执");
      check((await call("host_team_list")).length === 0, "拒绝后已保存团队执行");
      continue;
    }
    await until(
      () => completedReply(attempt.parent.id, "TEAM_RESULT"),
      "真实团队任务按依赖完成并自动续接",
    );
    const results = await receipts(attempt.parent.id);
    check(
      results.length === 1 && results[0].status === "succeeded" && results[0].teamId,
      "团队执行回执状态不正确",
    );
    check((await tasksFor(attempt.parent.id)).length === 0, "团队方案被拆成独立任务卡");
    const card = () =>
      document.querySelector('[aria-label="查看团队会话，协作实施与复核，已完成"]');
    await until(() => visible(card()), "团队会话入口显示在原回复");
    card().click();
    await until(() => document.querySelector(".side-chat"), "右侧打开团队会话");
    check(
      state().activeSession === attempt.parent.id && lookup(results[0].sessionId)?.mode === "team",
      "打开团队时离开了管家会话",
    );
    teamParentId = attempt.parent.id;
  }

  const team = (await call("host_team_list"))[0];
  check(state().activeSession === teamParentId, "团队续接没有使用原管家会话");
  const followup = state().send(`LUMO_QA_CONTINUATION_TEAM_PRIOR ${team.sessionId}`);
  await until(
    () => nodeContaining(".concierge-approval", "根据原交接跟进"),
    "后续团队方案仍须确认",
  );
  check((await call("host_team_list")).length === 1, "确认前创建了新团队");
  await click("确认并启动团队", nodeContaining(".concierge-approval", "根据原交接跟进"));
  await followup;
  await until(
    () => completedReply(teamParentId, "TEAM_PRIOR_RESULT"),
    "后续团队读取实际交接并完成",
  );
  const nextTeam = (await call("host_team_list")).find((item) => item.id !== team.id);
  check(nextTeam?.sessionId, "后续团队没有持久化");
  const foreign = await send(`LUMO_QA_CONTINUATION_TEAM_PRIOR_FOREIGN ${team.sessionId}`);
  await foreign.pending;
  await until(
    () => completedReply(foreign.parent.id, "TEAM_PRIOR_SCOPE_OK"),
    "其他管家会话无法复用交接",
  );

  await input("activate");
  const deletion = await send(
    "LUMO_QA_CONTINUATION_DELETE：安排有依赖的两项工作，验证删除正在运行的上游任务。",
  );
  await deletion.pending;
  const deleting = async () =>
    (await tasksFor(deletion.parent.id)).find((item) => item.title === "删除验收的上游");
  await until(
    async () => (await deleting())?.executionStatus === "running",
    "上游任务实际进入执行",
  );
  const original = await deleting();
  const oldReply = completedReply(deletion.parent.id, "DELETION_WAITING");
  check(oldReply, "缺少派发原回复");
  const runnableCard = () =>
    document.querySelector(`#message-${oldReply.id} .lumo-work-row[aria-label*="删除验收的上游"]`);
  await until(() => visible(runnableCard()), "原回复显示正在执行的任务入口");
  runnableCard().click();
  await until(() => document.querySelector(".task-inbox-panel"), "打开实际任务详情");
  const panel = document.querySelector(".task-inbox-panel");
  const more = () => button("任务更多操作", panel);
  await until(more, "任务详情的删除菜单");
  more().focus();
  more().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  const deleteItem = () => nodeContaining('[role="menuitem"]', "永久删除任务");
  await until(deleteItem, "永久删除菜单项");
  deleteItem().focus();
  check(document.activeElement === deleteItem(), "没有聚焦到永久删除菜单项");
  await input("key-enter");
  const confirm = () => document.querySelector("dialog.lumo-confirm[open]");
  await until(confirm, "显示永久删除确认");
  await click("永久删除", confirm());
  const deletedCard = () => document.querySelector(`#message-${oldReply.id} .lumo-work-deleted`);
  await until(() => {
    const failure = document.querySelector(".lumo-message-error .lumo-message-copy");
    if (failure) throw Error(`永久删除操作失败：${failure.textContent}`);
    return deletedCard()?.textContent.includes("任务已被手动永久删除，原任务入口已关闭。");
  }, "原回复保留清晰的删除说明");
  check(
    deletedCard().tagName === "DIV" && !deletedCard().querySelector("button"),
    "已删除任务仍可打开",
  );
  await until(
    () => completedReply(deletion.parent.id, "DELETED_NOTICE"),
    "宿主确认删除并自动汇总受阻依赖",
  );
  check(!(await deleting()), "任务仍在任务管理中");
  const retained = await receipts(deletion.parent.id);
  check(
    retained.some(
      (item) =>
        item.id === original.id && item.status === "deleted" && !item.sessionId && item.updatedAt,
    ),
    "删除回执没有持久关联原任务",
  );
  const closeRemovedTab = button("关闭标签页：删除验收的上游");
  if (closeRemovedTab) closeRemovedTab.click();
  check(state().activeSession === deletion.parent.id, "删除任务后离开了原管家会话");
  const drawer = () => document.querySelector(".lumo-activity-drawer.is-open");
  const deletedActivity = () =>
    Array.from(drawer()?.querySelectorAll(".lumo-activity-row") || []).find(
      (row) => row.querySelector("strong")?.textContent === "已删除任务",
    );
  await click("打开管家活动");
  await until(
    () => deletedActivity()?.textContent.includes("任务已被手动永久删除，原任务入口已关闭。"),
    "管家活动同步显示删除说明",
  );
  check(
    deletedActivity().tagName === "DIV" && !deletedActivity().querySelector("button"),
    "管家活动仍可打开已删除的任务",
  );
  await capture("deleted-task");
  await click("关闭管家活动", drawer());

  const saved = await call("load_state");
  state().update({
    sessions: saved.sessions,
    hostSessionRevision: saved.hostSessionRevision,
    hostEventCursor: saved.hostEventCursor,
  });
  await until(() => deletedCard()?.textContent.includes("已删除"), "重载会话后保留删除说明");
  await click("打开管家活动");
  await until(() => deletedActivity()?.textContent.includes("已删除"), "重载后活动仍保留删除记录");
  await click("关闭管家活动", drawer());
  await state().send("LUMO_QA_CONTINUATION_QUERY_DELETED：刚手动删除的任务现在是什么状态？");
  await until(
    () => completedReply(deletion.parent.id, "DELETED_QUERY"),
    "追问时说明删除且拒绝续接",
  );
  const finalTask = (await tasksFor(deletion.parent.id)).find(
    (item) => item.title === "删除验收的下游",
  );
  check(finalTask && !finalTask.runId, "下游任务被错误启动");

  const finished = setups[0];
  const completed = await call("task_inbox_get", { id: finished.taskId });
  await call("task_inbox_action", {
    request: {
      id: completed.id,
      revision: completed.revision,
      commandId: "delete-completed-qa",
      action: "delete",
    },
  });
  const completedWork = await receipts(finished.parentId);
  check(
    completedWork.some((item) => item.id === completed.id && item.status === "deleted"),
    "已交付任务删除后缺少历史回执",
  );
  return {
    passed: true,
    reuse: { sessionId: fixtures[0], parentId: reuse.parent.id },
    setups,
    setupCancelled: true,
    team: {
      id: team.id,
      sessionId: team.sessionId,
      followupId: nextTeam.id,
      planRejectedWithoutStart: true,
      priorHandoffScopeVerified: true,
    },
    deletion: {
      id: original.id,
      sessionId: original.sessionId,
      parentId: deletion.parent.id,
      dependentId: finalTask.id,
      removedFromInbox: true,
      originalCard: true,
      overview: true,
      reloaded: true,
      explicitStatusReply: true,
      completedTaskDeleted: completed.id,
    },
  };
}
