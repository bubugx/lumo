import { expect, it } from "vitest";
import { projectVoiceOutput } from "../src/lib/voice-output";
import { voiceHelp } from "../src/lib/voice-help";
import type { Session, Message } from "../src/lib/types";

const message = (id: string, role: Message["role"], text: string): Message => ({
  id,
  role,
  name: role,
  time: 1,
  blocks: [{ id: id + "text", type: "text", text }],
});
const session = (patch: Partial<Session>): Session => ({
  id: "chat",
  name: "会话",
  workspaceId: "",
  agentId: "codex",
  profileId: "",
  nativeIds: {},
  contextIds: [],
  roleIds: [],
  created: 1,
  mode: "single",
  status: "thinking",
  messages: [],
  ...patch,
});
it("shows only replies after this submission and updates streamed text", () => {
  const baseline = new Set(["old"]);
  const current = session({
    messages: [
      message("old", "assistant", "之前的回复"),
      message("user", "user", "新任务"),
      message("reply", "assistant", "正在检查"),
    ],
  });
  expect(projectVoiceOutput(current, baseline, "新任务")).toEqual({
    status: "Agent 正在处理",
    text: "正在检查",
    pending: true,
  });
  current.messages[2].blocks[0].text = "已完成检查";
  current.status = "completed";
  expect(projectVoiceOutput(current, baseline, "新任务")).toEqual({
    status: "Agent 已回复",
    text: "已完成检查",
    pending: false,
  });
});
it("reports queueing and permission approval from real session state", () => {
  const current = session({ queuedMessages: [message("queued", "user", "补充要求")] });
  expect(projectVoiceOutput(current, new Set(), "补充要求").status).toBe("消息已加入等待队列");
  current.queuedMessages = [];
  current.status = "approval";
  expect(projectVoiceOutput(current, new Set(), "补充要求").status).toBe("需要在客户端确认权限");
});
it("keeps a shortcut receipt tied to its turn when the same text is sent more than once", () => {
  const current = session({
    messages: [
      message("voice-a", "user", "整理结果"),
      message("reply-a", "assistant", "第一条的回复"),
      message("voice-b", "user", "整理结果"),
      message("reply-b", "assistant", "第二条的回复"),
    ],
    queuedMessages: [message("voice-c", "user", "整理结果")],
  });
  expect(projectVoiceOutput(current, new Set(), "整理结果", "voice-b").text).toBe("第二条的回复");
  expect(projectVoiceOutput(current, new Set(), "整理结果", "voice-c").status).toBe(
    "消息已加入等待队列",
  );
  expect(projectVoiceOutput(current, new Set(), "整理结果", "new-receipt")).toMatchObject({
    text: "等待会话更新…",
    pending: true,
  });
});
it("bounds large output and handles removed or archived conversations", () => {
  const current = session({ messages: [message("reply", "assistant", "长输出".repeat(2000))] });
  expect(projectVoiceOutput(current, new Set(), "任务").text.length).toBe(2400);
  expect(projectVoiceOutput(undefined, new Set(), "任务").pending).toBe(false);
  current.archivedAt = 1;
  expect(projectVoiceOutput(current, new Set(), "任务").status).toBe("会话已归档或移除");
});
it("translates system errors into specific settings guidance without guessing unrelated errors", () => {
  expect(voiceHelp("语音识别中断：Siri and Dictation are disabled。", true)).toMatchObject({
    title: "系统听写尚未开启",
    section: "dictation",
  });
  expect(voiceHelp("麦克风未获许可，请检查系统设置。", true)?.section).toBe("microphone");
  expect(voiceHelp("请在系统设置 → 隐私与安全性 → 语音识别中允许 Lumo。", true)?.section).toBe(
    "speech",
  );
  expect(voiceHelp("Agent 不可用", true)).toBeUndefined();
});
