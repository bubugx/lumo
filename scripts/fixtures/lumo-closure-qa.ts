async function verifyClosure({ state, until, check }) {
  state().update({ lumoSettings: { confirmDispatch: false, permissionMode: "auto" } });
  const parent = state().newSession("single", "qa-project", { kind: "lumo" });
  await state().save();

  const title = "交付闭环验收";
  const parentSession = () => state().sessions.find((session) => session.id === parent.id);
  const parentReply = (text) =>
    parentSession().messages.findLast(
      (message) =>
        message.role === "assistant" &&
        message.status === "completed" &&
        message.blocks.some((block) => block.text?.includes(text)),
    );
  const task = async () =>
    (await call("task_inbox_list", { offset: 0, limit: 100 })).items.find(
      (item) => item.source.id === `lumo:${parent.id}`,
    );
  const panel = () => document.querySelector(".task-inbox-panel");
  const button = (root, label) =>
    Array.from(root?.querySelectorAll("button") || []).find(
      (node) => node.textContent.trim() === label && !node.disabled && node.getClientRects().length,
    );
  const click = async (locate, label) => {
    await until(locate, label);
    locate().click();
    check(state().activeSession === parent.id, `${label} 切换了主管家会话`);
  };
  const card = (action, status) => () =>
    document.querySelector(
      `.message.assistant .lumo-work-row[aria-label="${action}，${title}，${status}"]`,
    );

  await state().send("CLOSURE_LUMO_TASK：创建可审核任务，在管家内回答、授权并查看交付。");
  await click(card("回答问题", "等待回答"), "回复下的等待回答卡片");
  await until(() => panel()?.querySelector(".question-card"), "任务详情打开执行会话中的提问");
  check(!button(panel(), "提交回答"), "空回答可被提交");
  await click(() => panel()?.querySelector(".question-card .answer-choice"), "选择答案");
  await click(() => button(panel(), "提交回答"), "提交答案");
  await click(card("处理授权", "等待授权"), "回复下的等待授权卡片");
  await click(() => button(panel(), "允许此次操作"), "通过执行授权");

  await until(() => parentReply("交付已准备好"), "宿主自动续接并生成管家回复");
  const first = await task();
  check(first.stage === "review", "执行成功后的任务应等待用户验收");
  const receipt = parentReply("交付已准备好");
  check(receipt.lumoWorkIds?.includes(first.id), "自动续接回复没有关联原任务");
  await until(
    () => document.querySelector(`#message-${receipt.id} .lumo-work-row`),
    "自动续接回复中的结构化任务回执",
  );
  check(
    parentSession().messages.some((message) => message.id.startsWith("lumo-result-")),
    "未触发宿主回执",
  );
  check(!document.querySelector('[id^="message-lumo-result-"]'), "宿主回执出现在用户消息中");

  await click(card("审核交付", "待审核"), "打开右侧任务审核");
  await until(() => panel()?.innerText.includes("交付文件 closure.txt 已就绪"), "查看交付正文");
  await click(() => button(panel(), "提出修改"), "提出修改");
  await until(() => document.querySelector(".task-inbox-rework-modal textarea"), "修改意见表单");
  const textarea = document.querySelector(".task-inbox-rework-modal textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(
    textarea,
    "QA_CLOSURE_REWORK 更新原交付。",
  );
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  await click(
    () => button(document.querySelector(".task-inbox-rework-modal"), "提交修改并继续"),
    "提交审核意见",
  );
  await until(async () => {
    const revised = await task();
    return revised.stage === "review" && revised.runId !== first.runId;
  }, "原任务重新提交审核");
  const revised = await task();
  check(revised.sessionId === first.sessionId, "退回修改创建了新会话");

  await state().send("CLOSURE_LUMO_CONTINUE：请在原任务上补做一次验证。");
  await until(() => parentReply("已把补充验证交给原执行会话"), "通过管家文字追加原任务指令");
  await until(async () => {
    const continued = await task();
    const newReceipt = parentSession().messages.findLast((message) =>
      message.lumoWorkIds?.includes(first.id),
    );
    return (
      continued.stage === "review" &&
      continued.runId !== revised.runId &&
      newReceipt?.id !== receipt.id &&
      newReceipt?.status === "completed"
    );
  }, "补充要求执行完毕，同一任务再次待审核");
  await click(card("审核交付", "待审核"), "在管家内打开更新后的交付");
  await until(() => panel()?.innerText.includes("修改已完成"), "显示最新一轮交付正文");
  await click(() => button(panel(), "通过审核"), "通过审核");
  await until(card("查看任务详情", "已完成"), "通过审核后原卡片更新为已完成");
  const approved = await task();
  const previousReceipt = parentReply("交付已准备好");
  const followupMessage = parentSession().messages.find(
    (message) =>
      message.role === "user" &&
      message.blocks.some((block) => block.text?.startsWith("CLOSURE_LUMO_CONTINUE")),
  );
  check(followupMessage, "补充要求的原始消息不存在");
  await state().send("CLOSURE_LUMO_REOPEN：请在刚验收的任务上继续补充交付。", [], {
    editMessageId: followupMessage.id,
  });
  await until(() => parentReply("已继续已验收的原任务"), "已完成目标的原消息可编辑后再次执行");
  await until(async () => {
    const reopened = await task();
    const latest = parentReply("交付已准备好");
    return (
      reopened.stage === "review" &&
      reopened.runId !== approved.runId &&
      latest &&
      latest.id !== previousReceipt.id &&
      latest.lumoWorkIds?.includes(first.id)
    );
  }, "已验收的任务继续执行并回到待审核");
  await click(card("审核交付", "待审核"), "打开验收后的新一轮交付");
  await until(() => panel()?.innerText.includes("验收后的补充修改已完成"), "查看新一轮交付正文");
  await click(() => button(panel(), "通过审核"), "再次通过审核");
  await until(card("查看任务详情", "已完成"), "重复验收后原任务卡片更新");
  const final = await task();
  check(
    final.stage === "done" && final.id === first.id && final.sessionId === first.sessionId,
    "最终保存的任务或会话不一致",
  );
  return {
    taskId: final.id,
    sessionId: final.sessionId,
    inConversation: true,
    questionAnswered: true,
    permissionGranted: true,
    assistantReceipt: true,
    userReceiptHidden: true,
    reworkInSameSession: true,
    followupInSameSession: true,
    approved: true,
    parentSessionId: parent.id,
    reusedUserMessageId: followupMessage.id,
    continuedAfterApproval: true,
  };
}
