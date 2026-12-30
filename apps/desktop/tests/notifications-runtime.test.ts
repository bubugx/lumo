import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledTask } from "../src/lib/types";
const fixture = vi.hoisted(() => ({
  state: {} as any,
  call: vi.fn(),
  sequence: 0,
}));
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => fixture.state },
  syncHostProjection: async () => {},
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: fixture.call,
  uid: () => `notify-fixture-${++fixture.sequence}`,
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
import {
  flushScheduledNotifications,
  scheduledNotificationText,
} from "../src/lib/schedule-notifications";
import { setLanguagePreference } from "../src/lib/i18n";
import { settingsMessage } from "../src/lib/settings-messages";
import { runDueSchedules, runScheduledTask, saveScheduledTask } from "../src/lib/schedules";
function plan(patch: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "plan",
    name: "日报",
    prompt: "请生成日报",
    agentId: "codex",
    profileId: "",
    workspaceId: "",
    permissionMode: "auto",
    frequency: "once",
    time: "2020-01-01T09:00",
    intervalMinutes: 5,
    nextRun: 1,
    enabled: true,
    runs: [],
    ...patch,
  };
}
const current = () => fixture.state.schedules[0] as ScheduledTask;
const record = () => current().runs[0];
beforeEach(async () => {
  await setLanguagePreference("zh-CN");
  fixture.call.mockReset().mockImplementation(async (command: string, args: any) => {
    if (command !== "notification_deliver") return null;
    return (args.channelIds.length ? args.channelIds : ["system"]).map((channelId: string) => ({
      channelId,
      name: channelId,
      status: "sent",
      at: Date.now(),
    }));
  });
  fixture.state = {
    schedules: [plan()],
    sessions: [],
    save: vi.fn(async () => {}),
    notify: vi.fn(),
    update: (patch: object) => Object.assign(fixture.state, patch),
    send: vi.fn(async (_prompt: string, _files: unknown, options: { sessionId: string }) => {
      fixture.state.sessions = fixture.state.sessions.map((s: any) =>
        s.id === options.sessionId
          ? {
              ...s,
              status: "completed",
              messages: [
                {
                  id: "reply",
                  runId: "native-reply",
                  role: "assistant",
                  name: "Agent",
                  blocks: [{ id: "text", type: "text", text: "日报已经生成" }],
                  finishedAt: 2,
                  status: "completed",
                  time: 1,
                },
              ],
            }
          : s,
      );
    }),
  };
});
const settled = () =>
  vi.waitFor(() => expect(record().notification?.state).not.toMatch(/pending|sending/));
describe("scheduled notifications", () => {
  it("automatically defaults an unbound run to system notification with its real final answer", async () => {
    await runScheduledTask("plan");
    await settled();
    expect(fixture.call).toHaveBeenCalledWith(
      "notification_deliver",
      expect.objectContaining({
        channelIds: [],
        notice: { title: "Lumo · 日报 · 已完成", text: "日报已经生成" },
      }),
    );
    expect(record().notification).toMatchObject({
      state: "sent",
      receipts: [{ channelId: "system", status: "sent" }],
    });
    await runDueSchedules();
    await flushScheduledNotifications();
    expect(fixture.call.mock.calls.filter((c) => c[0] === "notification_deliver")).toHaveLength(1);
  });
  it("snapshots bindings before dispatch and preserves them when the plan changes during a run", async () => {
    fixture.state.schedules = [plan({ notificationChannelIds: ["feishu", "telegram", "feishu"] })];
    fixture.state.send.mockImplementation(async () => {
      fixture.state.schedules = [{ ...current(), notificationChannelIds: ["slack"] }];
      fixture.state.sessions[0] = {
        ...fixture.state.sessions[0],
        status: "thinking",
        messages: [
          {
            id: "a",
            role: "assistant",
            blocks: [],
            runId: "native",
            status: "thinking",
            time: 1,
          },
        ],
      };
    });
    await runScheduledTask("plan");
    expect(fixture.call).not.toHaveBeenCalled();
    expect(record().notification?.channelIds).toEqual(["feishu", "telegram"]);
    // A restored terminal receipt resolves the ambiguous dispatch, then triggers the same intent.
    fixture.state.sessions[0] = {
      ...fixture.state.sessions[0],
      status: "completed",
      messages: [
        {
          ...fixture.state.sessions[0].messages[0],
          status: "completed",
          finishedAt: 2,
        },
      ],
    };
    await runDueSchedules();
    await settled();
    expect(fixture.call).toHaveBeenCalledWith(
      "notification_deliver",
      expect.objectContaining({ channelIds: ["feishu", "telegram"] }),
    );
  });
  it("does not send historical runs, active runs, or an unknown dispatch", async () => {
    fixture.state.schedules = [
      plan({
        enabled: false,
        runs: [
          { id: "old", sessionId: "s1", started: 1, status: "completed" },
          {
            id: "active",
            sessionId: "s2",
            started: 1,
            status: "thinking",
            notification: { channelIds: [], state: "pending" },
          },
          {
            id: "unknown",
            sessionId: "s3",
            started: 1,
            status: "error",
            dispatchState: "unknown",
            notification: { channelIds: [], state: "pending" },
          },
        ],
      }),
    ];
    await flushScheduledNotifications();
    expect(fixture.call).not.toHaveBeenCalled();
  });
  it("restores a sending intent with a stable ID and coalesces overlapping timer ticks", async () => {
    fixture.state.schedules = [
      plan({
        runs: [
          {
            id: "restore",
            sessionId: "s",
            started: 1,
            status: "completed",
            notification: { channelIds: ["qq"], state: "sending" },
          },
        ],
      }),
    ];
    let finish!: (v: any) => void;
    fixture.call.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = flushScheduledNotifications();
    await vi.waitFor(() => expect(fixture.call).toHaveBeenCalledTimes(1));
    await flushScheduledNotifications();
    expect(fixture.call).toHaveBeenCalledTimes(1);
    finish([
      {
        channelId: "qq",
        name: "QQ",
        status: "unknown",
        detail: "上次发送被中断",
        at: 1,
      },
    ]);
    await first;
    expect(fixture.call).toHaveBeenCalledWith(
      "notification_deliver",
      expect.objectContaining({ deliveryId: "schedule:restore" }),
    );
    expect(record().notification?.state).toBe("unknown");
  });
  it("shows per-channel errors and the native system fallback without changing task success", async () => {
    fixture.call.mockResolvedValue([
      {
        channelId: "slack",
        name: "Slack",
        status: "error",
        detail: "HTTP 403",
        at: 1,
      },
      { channelId: "system", name: "系统通知", status: "sent", at: 1 },
    ]);
    fixture.state.schedules = [plan({ notificationChannelIds: ["slack"] })];
    await runScheduledTask("plan");
    await settled();
    expect(record().status).toBe("completed");
    expect(record().notification).toMatchObject({
      state: "error",
      receipts: [
        { channelId: "slack", status: "error" },
        { channelId: "system", status: "sent" },
      ],
    });
    expect(fixture.state.notify).toHaveBeenCalledWith(expect.stringContaining("未全部送达"));
  });
  it("waits for a durable run before sending and retries a failed save", async () => {
    fixture.state.schedules = [
      plan({
        runs: [
          {
            id: "disk",
            sessionId: "s",
            started: 1,
            status: "completed",
            notification: { channelIds: [], state: "pending" },
          },
        ],
      }),
    ];
    fixture.state.save.mockRejectedValueOnce(new Error("disk full"));
    await flushScheduledNotifications();
    expect(fixture.call).not.toHaveBeenCalled();
    expect(record().status).toBe("completed");
    expect(record().notification?.detail).toContain("disk full");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_001);
    try {
      await flushScheduledNotifications();
      expect(fixture.call).toHaveBeenCalledTimes(1);
      expect(record().notification?.state).toBe("sent");
      expect(record().notification?.detail).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });
  it("keeps a terminal notification receipt recovered while saving a sending intent", async () => {
    fixture.state.schedules = [
      plan({
        runs: [
          {
            id: "receipt-recovered",
            sessionId: "s",
            started: 1,
            status: "completed",
            notification: { channelIds: [], state: "sending" },
          },
        ],
      }),
    ];
    const receipt = {
      channelIds: [],
      state: "sent",
      receipts: [{ channelId: "system", name: "System", status: "sent", at: 2 }],
    };
    fixture.state.save.mockImplementationOnce(async () => {
      fixture.state.schedules = [{ ...current(), runs: [{ ...record(), notification: receipt }] }];
    });
    fixture.call.mockRejectedValue(new Error("IPC unavailable"));

    await flushScheduledNotifications();

    expect(fixture.call).not.toHaveBeenCalled();
    expect(record().notification).toEqual(receipt);
    expect(fixture.state.notify).not.toHaveBeenCalled();
  });
  it("retries a failed receipt save without sending again or repeating the notice", async () => {
    fixture.state.schedules = [
      plan({
        runs: [
          {
            id: "receipt-conflict",
            sessionId: "s",
            started: 1,
            status: "completed",
            notification: { channelIds: [], state: "pending" },
          },
        ],
      }),
    ];
    const conflict = new Error("会话已由其他操作更新，请重新载入后重试，原数据未被覆盖");
    fixture.state.save
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict);
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await flushScheduledNotifications();
      expect(record().notification).toMatchObject({
        state: "sent",
        receipts: [{ status: "sent" }],
      });
      await flushScheduledNotifications();
      expect(fixture.state.save).toHaveBeenCalledTimes(2);
      for (let i = 0; i < 2; i++) {
        now += 30_001;
        await flushScheduledNotifications();
      }
      expect(fixture.state.save).toHaveBeenCalledTimes(4);
      expect(fixture.state.notify).toHaveBeenCalledTimes(1);
      expect(fixture.call).toHaveBeenCalledTimes(1);
      await flushScheduledNotifications();
      expect(fixture.state.save).toHaveBeenCalledTimes(4);
    } finally {
      clock.mockRestore();
    }
  });
  it("unconfirmed IPC is visible and never automatically retried", async () => {
    fixture.call.mockRejectedValue(new Error("IPC unavailable"));
    await runScheduledTask("plan");
    await settled();
    expect(record().notification).toMatchObject({
      state: "error",
      detail: "IPC unavailable",
    });
    await flushScheduledNotifications();
    expect(fixture.call).toHaveBeenCalledTimes(1);
  });
  it("reports a definite launch failure and includes filenames without attaching local files", async () => {
    const task = plan();
    const run = {
      id: "r",
      sessionId: "s",
      started: 1,
      status: "idle" as const,
      dispatchState: "not-started" as const,
      detail: "Agent 未安装",
      result: {
        text: "",
        files: [{ path: "/private/report.md", name: "report.md", extension: "MD" }],
      },
    };
    expect(scheduledNotificationText(task, run)).toEqual({
      title: "Lumo · 日报 · 未启动",
      text: "Agent 未安装\n\n交付文件：report.md\n请在 Lumo 中查看完整文件。",
    });
    fixture.state.send.mockResolvedValue(undefined);
    await runScheduledTask("plan");
    await settled();
    expect(fixture.call).toHaveBeenCalledWith(
      "notification_deliver",
      expect.objectContaining({
        notice: expect.objectContaining({
          title: expect.stringContaining("未启动"),
        }),
      }),
    );
  });
  it("uses English for notification titles, fallbacks, and file labels while preserving task output", async () => {
    await setLanguagePreference("en");
    const task = plan();
    const run = {
      id: "run",
      sessionId: "session",
      started: 1,
      status: "completed" as const,
      result: {
        text: "日报已经生成",
        files: [{ path: "/private/日报.md", name: "日报.md", extension: "MD" }],
      },
    };
    expect(scheduledNotificationText(task, run)).toEqual({
      title: "Lumo · 日报 · Completed",
      text: "日报已经生成\n\nOutput files: 日报.md\nOpen them in Lumo.",
    });
    expect(scheduledNotificationText(task, { ...run, result: undefined }).text).toBe(
      "Scheduled task status: Completed. Open Lumo for run details.",
    );
    expect(
      scheduledNotificationText(task, {
        ...run,
        result: undefined,
        detail: "Agent 未安装",
      }).text,
    ).toBe("The agent is not installed.");
  });

  it("localizes native messages using the current language while preserving unknown diagnostics", async () => {
    const validation = "快捷键无效或重复";
    expect(settingsMessage(validation)).toBe(validation);
    await setLanguagePreference("en");
    expect(settingsMessage(validation)).toBe(
      "Choose a valid shortcut that is not already assigned.",
    );
    expect(settingsMessage("平台拒绝通知（错误码 403）")).toContain("code 403");
    expect(settingsMessage("请填写 webhookUrl")).toBe("Enter the webhook URL.");
    const diagnostic = "Vendor: 网络错误 (error 53)";
    expect(settingsMessage(diagnostic)).toBe(diagnostic);
    expect(settingsMessage("Error: Lumo 远程连接未开启或已关闭")).toBe(
      "Remote connections are off. Turn them on to continue.",
    );
    await setLanguagePreference("zh-CN");
    expect(settingsMessage(validation)).toBe(validation);
  });
  it("saves binding changes with normal schedule conflict protection and rejects malformed IDs", async () => {
    const original = current();
    await saveScheduledTask(
      { ...original, notificationChannelIds: ["qq", "qq", "slack"] },
      original,
    );
    expect(current().notificationChannelIds).toEqual(["qq", "slack"]);
    await expect(
      saveScheduledTask({ ...original, notificationChannelIds: ["telegram"] }, original),
    ).rejects.toThrow("notificationChannelIds");
    const latest = current();
    await expect(
      saveScheduledTask({ ...latest, notificationChannelIds: [null as unknown as string] }, latest),
    ).rejects.toThrow("通知渠道配置无效");
  });
});
