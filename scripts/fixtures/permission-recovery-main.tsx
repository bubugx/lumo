import React from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { App } from "../../apps/desktop/src/App";
import { useHub, setSessionPermission, syncHostEvents } from "../../apps/desktop/src/lib/store";
import { initial } from "../../apps/desktop/src/lib/hub-defaults";
import { call } from "../../apps/desktop/src/lib/bridge";
import { flushScheduledNotifications } from "../../apps/desktop/src/lib/schedule-notifications";
import { setLanguagePreference } from "../../apps/desktop/src/lib/i18n";
import { initializeTheme } from "../../apps/desktop/src/lib/theme";
import type { Agent, ScheduledTask, Session, Snapshot } from "../../apps/desktop/src/lib/types";
import type { HostReplay, StoredHostEvent } from "../../apps/desktop/src/lib/host-stream";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../apps/desktop/src/pet.less";
import "../../apps/desktop/src/onboarding.less";
import "../../apps/desktop/src/quick-starts.less";

const { endpoint, project, agent } = (
  globalThis as typeof globalThis & {
    __permissionRecoveryQA: { endpoint: string; project: string; agent: Agent };
  }
).__permissionRecoveryQA;
const state = () => useHub.getState();
const chat = () => state().sessions.find((session) => session.id === "qa-cursor")!;
const disk = () => invoke<Snapshot>("load_state");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const checks: string[] = [],
  errors: string[] = [];
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
  checks.push(label);
}
async function until<T>(read: () => T | Promise<T>, label: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 350; i++) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await wait(40);
  }
  throw Error(`等待超时：${label} / ${state().notice}`);
}
async function click(selector: string, label: string) {
  (await until(() => document.querySelector<HTMLElement>(selector), label)).click();
}
async function selectPermission(label: string) {
  await click(".permission-trigger", "权限菜单");
  (
    await until(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>(".permission-option")).find((button) =>
          button.textContent?.includes(label),
        ),
      label,
    )
  ).click();
}
async function history() {
  const events: StoredHostEvent[] = [];
  let cursor = 0;
  for (;;) {
    const page = await call<HostReplay>("host_event_replay", { cursor, limit: 100 });
    events.push(...page.events);
    cursor = page.nextCursor;
    if (!page.hasMore) return events;
  }
}
const report = (data: unknown) =>
  fetch(`${endpoint}/result`, { method: "POST", body: JSON.stringify(data) });

void (async () => {
  try {
    localStorage.clear();
    await setLanguagePreference("zh-CN");
    localStorage.setItem("lumo.telemetry", "false");
    initializeTheme();
    const base: Session = {
      id: "qa-cursor",
      name: "Cursor 权限验收",
      renamed: true,
      workspaceId: "project",
      agentId: "cursor",
      mode: "single",
      roleIds: [],
      profileId: "",
      nativeIds: {},
      messages: [],
      status: "idle",
      permissionMode: "ask",
      created: Date.now(),
    };
    const other: Session = {
      ...base,
      id: "other",
      name: "独立会话",
      status: "completed",
      messages: [
        {
          id: "seed",
          role: "assistant",
          name: "QA",
          time: 1,
          finishedAt: 2,
          status: "completed",
          blocks: [{ id: "seed-text", type: "text", text: "独立会话历史 ".repeat(1200) }],
        },
      ],
    };
    useHub.setState({
      ...initial,
      detect: async () =>
        useHub.setState({ detections: [{ id: "cursor", installed: true }], detecting: false }),
      scan: async () => {},
      agents: [agent],
      resources: [],
      roles: [],
      profiles: [],
      plugins: [],
      workspaces: [{ id: "project", name: "隔离项目", path: project }],
      sessions: [base, other],
      activeSession: base.id,
      activeWorkspace: "project",
      defaultPermissionMode: "ask",
      petEnabled: false,
      activityFloatEnabled: false,
      sidebarCollapsed: false,
    });
    await state().save();
    useHub.subscribe((next, before) => {
      if (
        next.notice !== before.notice &&
        /宿主会话元数据无效|会话列表尚未同步宿主变更|通知回执暂未保存|会话已由其他操作更新|授权请求已失效|需要失效的原生会话不存在/.test(
          next.notice,
        )
      )
        errors.push(next.notice);
    });
    createRoot(document.getElementById("root")!).render(<App initialOnboarding={false} />);
    await until(() => state().ready && document.querySelector(".permission-trigger"), "工作台启动");

    const costUsd = 7.509047293569893e-10;
    state().update({
      usageRecords: {
        fixture: {
          agentId: "cursor",
          profileId: "",
          scope: "run",
          scopeId: "fixture",
          source: "fixture",
          firstSeen: 1,
          updatedAt: 1,
          costUsd,
        },
      },
    });
    await state().save();
    for (const sidebarWidth of [300, 301]) {
      state().update({ sidebarWidth });
      await state().save();
    }
    check((await disk()).usageRecords?.fixture.costUsd === costUsd, "小数往返后连续保存成功");

    const first = state().send("RUN_MULTI");
    await until(() => document.querySelector(".approval-card"), "工具审批卡片");
    await until(
      async () => (await history()).filter((event) => event.kind === "agent.approval").length === 8,
      "8 个待审批请求",
    );
    await selectPermission("完全访问");
    await until(
      () => chat().permissionMode === "full" && state().defaultPermissionMode === "full",
      "完全访问生效",
    );
    await first;
    await until(
      () => chat().status === "completed" && !document.querySelector(".approval-card"),
      "审批全部完成",
    );
    check(
      (await history()).filter((event) => event.kind === "agent.approval_resolved").length === 9,
      "全部 9 个审批得到原生响应",
    );
    await state().send("RUN_MULTI_SECOND");
    await until(() => chat().status === "completed", "完全访问下一轮完成");
    const second = await history();
    check(
      second.filter((event) => event.kind === "agent.approval").length === 8 &&
        second.filter((event) => event.kind === "agent.approval_resolved").length === 18,
      "完全访问新一轮 9 个工具自动通过",
    );
    await state().save();

    const original = await disk();
    await invoke("save_state", {
      snapshot: {
        ...original,
        sessions: original.sessions.map((session) =>
          session.id === other.id
            ? {
                ...session,
                name: "另一操作保存的会话",
                messages: [
                  ...session.messages,
                  {
                    id: "new-message",
                    role: "user",
                    name: "QA",
                    time: 3,
                    blocks: [{ id: "new-text", type: "text", text: "另一操作保存的消息" }],
                  },
                ],
              }
            : session,
        ),
      },
    });
    await selectPermission("请求批准");
    await until(
      () => chat().permissionMode === "ask" && state().defaultPermissionMode === "ask",
      "切回确认模式",
    );
    await state().save();
    const afterChange = await disk();
    check(
      afterChange.sessions.find((session) => session.id === other.id)?.name ===
        "另一操作保存的会话" &&
        afterChange.sessions
          .find((session) => session.id === other.id)
          ?.messages.some((message) => message.id === "new-message"),
      "权限变更保留另一会话的新名称和消息",
    );

    await Promise.all([
      setSessionPermission(base.id, "full"),
      setSessionPermission(base.id, "ask"),
    ]);
    const afterRapid = await disk();
    check(
      afterRapid.defaultPermissionMode === "ask" &&
        afterRapid.sessions.find((session) => session.id === base.id)?.permissionMode === "ask",
      "快速切换后会话和默认权限一致",
    );
    const manual = state().send("MANUAL_SINGLE");
    await until(() => document.querySelector(".approval-card"), "确认模式重新要求审批");
    (
      await until(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>(".approval-card button")).find(
            (button) => button.textContent?.includes("允许此次操作"),
          ),
        "手动允许",
      )
    ).click();
    await manual;
    await until(
      () => chat().status === "completed" && !document.querySelector(".approval-card"),
      "手动审批完成",
    );
    checks.push("重新启用确认模式的手动审批通过");

    const channelId = crypto.randomUUID();
    await call("notification_channel_save", {
      channel: {
        id: channelId,
        name: "隔离 Webhook",
        kind: "webhook",
        enabled: true,
        config: { webhookUrl: `${endpoint}/webhook` },
        configuredSecrets: [],
      },
    });
    const task: ScheduledTask = {
      id: "receipt-plan",
      name: "旧计划名",
      prompt: "隔离测试",
      agentId: "cursor",
      profileId: "",
      workspaceId: "project",
      permissionMode: "ask",
      frequency: "once",
      time: "2020-01-01T09:00",
      intervalMinutes: 5,
      nextRun: 0,
      enabled: false,
      runs: [
        {
          id: "receipt-run",
          sessionId: base.id,
          started: 1,
          status: "completed",
          notification: { state: "pending", channelIds: [channelId] },
          result: { text: "验收完成", files: [] },
        },
      ],
    };
    state().update({ schedules: [task] });
    await state().save();
    const delivery = flushScheduledNotifications();
    await until(
      async () => Number(await (await fetch(`${endpoint}/webhook-count`)).text()) === 1,
      "Webhook 收到通知",
    );
    const beforeReceipt = await disk();
    await invoke("save_state", {
      snapshot: {
        ...beforeReceipt,
        schedules: beforeReceipt.schedules?.map((plan) => ({ ...plan, name: "新计划名" })),
        sessions: beforeReceipt.sessions.map((session) =>
          session.id === other.id ? { ...session, name: "回执期间修改的会话名" } : session,
        ),
      },
    });
    (
      await until(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>(".chat-open")).find((button) =>
            button.textContent?.includes("另一操作保存的会话"),
          ),
        "独立会话入口",
      )
    ).click();
    await until(
      () =>
        state().activeSession === other.id &&
        state().sessions.find((session) => session.id === other.id)?.viewedResultId,
      "打开未读会话",
    );
    await click('[aria-label="返回上个会话"]', "返回主会话");
    await until(() => state().activeSession === base.id, "返回主会话成功");
    await click('[aria-label="前往下个会话"]', "前往下一会话");
    await until(() => state().activeSession === other.id, "前进会话成功");
    await fetch(`${endpoint}/release-webhook`);
    await delivery;
    await state().save();
    const afterReceipt = await disk();
    check(
      afterReceipt.schedules?.[0].name === "新计划名" &&
        afterReceipt.schedules[0].runs[0].notification?.receipts?.[0].status === "sent",
      "同计划配置和通知回执并发修改均保存",
    );
    check(
      afterReceipt.sessions.find((session) => session.id === other.id)?.name ===
        "回执期间修改的会话名" &&
        afterReceipt.sessions.find((session) => session.id === other.id)?.viewedResultId,
      "前进返回期间保留会话更新与已读状态",
    );
    await flushScheduledNotifications();
    check(Number(await (await fetch(`${endpoint}/webhook-count`)).text()) === 1, "通知只发送一次");

    await click('[aria-label="返回上个会话"]', "回到主会话");
    await until(() => state().activeSession === base.id, "主会话已选中");
    state().removeSession(other.id);
    await invoke("set_session_permission", { sessionId: other.id, mode: "full" });
    await syncHostEvents();
    await state().save();
    const recovered = (await disk()).sessions.find((session) => session.id === other.id);
    check(
      recovered?.permissionMode === "full" &&
        recovered.messages.some((message) => message.id === "new-message"),
      "本地删除与宿主权限变更冲突后恢复会话",
    );
    await state().init();
    await until(() => state().ready, "重新载入工作台");
    check(
      state().defaultPermissionMode === "ask" &&
        state().schedules?.[0].runs[0].notification?.state === "sent",
      "重载后权限和通知回执保留",
    );
    check(errors.length === 0, "没有重复的保存或权限错误提示");
    await report({ passed: true, checks, errors });
  } catch (error) {
    await report({
      passed: false,
      checks,
      errors,
      error: String(error),
      notice: state().notice,
      body: document.body.innerText.slice(-1600),
    });
  }
})();
