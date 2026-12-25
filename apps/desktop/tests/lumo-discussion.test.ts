import { expect, it } from "vitest";
import {
  earlierLumoReplies,
  lumoDiscussions,
  lumoStoppedReplyText,
  lumoSummary,
  lumoWorkByMessage,
  isRoutineLumoProgress,
} from "../src/lib/lumo-discussion";
import type { Message } from "../src/lib/types";
import type { LumoWork } from "@lumo/protocol/lumo";

const row = (
  id: string,
  role: Message["role"],
  text: string,
  fields: Partial<Message> = {},
): Message => ({
  id,
  role,
  name: role === "assistant" ? "Lumo" : "你",
  time: 1,
  blocks: [{ id: `${id}-text`, type: "text", text }],
  ...fields,
});

it("uses the provider's final answer and falls back to the prose following the tools", () => {
  const message = row("reply", "assistant", "", {
    blocks: [
      { id: "commentary", type: "text", text: "我会先查验证状态。", phase: "commentary" },
      { id: "thought", type: "thought", text: "处理步骤" },
      { id: "tool", type: "tool", text: "工具结果" },
      { id: "answer", type: "text", text: "已验收。<lumo-related>source</lumo-related>" },
      { id: "later", type: "thought", text: "额外日志" },
    ],
  });
  expect(lumoSummary(message)).toBe("已验收。");
  message.blocks[3].phase = "final_answer";
  message.blocks.push({ id: "extra-tool", type: "tool", text: "后续工具事件" });
  expect(lumoSummary(message)).toBe("已验收。");
});

it("shows declared answer text before the run ends without displaying commentary or unknown text", () => {
  const message = row("reply", "assistant", "", {
    status: "thinking",
    blocks: [
      { id: "setup", type: "text", text: "准备开始。", phase: "commentary" },
      { id: "tool", type: "tool", text: "内部工具结果" },
      { id: "unknown", type: "text", text: "尚未标记的文字。" },
      { id: "reasoning", type: "thought", text: "内部思考" },
    ],
  });
  expect(lumoSummary(message, undefined, true)).toBe("");
  message.blocks.push({
    id: "partial",
    type: "text",
    text: "已完成筛选。",
    phase: "partial_answer",
  });
  expect(lumoSummary(message, undefined, true)).toBe("已完成筛选。");
  const final: Message["blocks"][number] = {
    id: "final",
    type: "text",
    text: "四项测试通过。<lu",
    phase: "final_answer",
  };
  message.blocks.push(final);
  expect(lumoSummary(message, undefined, true)).toBe("已完成筛选。\n\n四项测试通过。");
  final.text = "四项测试通过。<lumo-related>request</lumo-related>";
  expect(lumoSummary(message)).toBe("已完成筛选。\n\n四项测试通过。");
});

it("reconciles a reply split by a user message with its full final snapshot", () => {
  const answer = (id: string, text: string, status?: string) =>
    row(id, "assistant", "", {
      blocks: [{ id: "output", type: "text", phase: "final_answer", text, status }],
    });
  const earlier = answer("earlier", "筛选验证");
  const streaming = answer("latest", "已通过。");
  const finished = answer("latest", "筛选验证已通过。", "completed");
  expect(lumoSummary(streaming, [earlier, streaming], true)).toBe("筛选验证已通过。");
  expect(lumoSummary(finished, [earlier, finished])).toBe("筛选验证已通过。");
});

it("uses the saved text of a completed remote reply even when it has no blocks", () => {
  const message = {
    id: "remote-reply",
    role: "assistant",
    time: 1,
    text: "已核对交付文件。<lumo-related>original</lumo-related>",
  };
  expect(lumoSummary(message)).toBe("已核对交付文件。");
  expect(lumoSummary(message, undefined, true)).toBe("");
});

it("labels a stopped automatic summary separately from a stopped conversation turn", () => {
  expect(lumoStoppedReplyText({ id: "lumo-answer-saved" })).toBe("结果汇总已停止。");
  expect(lumoStoppedReplyText({ id: "segment", runId: "lumo-resume-result" })).toBe(
    "结果汇总已停止。",
  );
  expect(lumoStoppedReplyText({ id: "ordinary-reply", runId: "manual-run" })).toBe(
    "这次处理已停止。",
  );
});

it("collects quoted replies, child work and explicit same-topic links across interleaved turns", () => {
  const messages = [
    row("original", "user", "请帮我跑验收"),
    row("dispatch", "assistant", "我已安排", { runId: "manager-run", lumoReplyTo: "original" }),
    row("other", "user", "查下另一个项目"),
    row("other-answer", "assistant", "另一个项目的结果", { lumoReplyTo: "other" }),
    row("notice", "assistant", "已经交付", { lumoProgress: true, lumoWorkIds: ["work"] }),
    row("quoted", "user", "这个能验收吗？", {
      blocks: [
        {
          id: "quote",
          type: "text",
          text: "回复",
          textReference: { sessionId: "manager", messageId: "notice" },
        },
      ],
    }),
    row("answer", "assistant", "可以了", { lumoReplyTo: "quoted" }),
    row("unquoted", "user", "继续补齐验收"),
    row("linked", "assistant", "我会继续。\n<lumo-related>dispatch</lumo-related>", {
      lumoReplyTo: "unquoted",
    }),
    row("lumo-result-private", "user", "宿主内部回执"),
    row("resumed", "assistant", "验收完成", { runId: "resume", lumoWorkIds: ["work"] }),
  ];
  const groups = lumoDiscussions("manager", messages, [
    {
      id: "work",
      kind: "session",
      agentId: "qa",
      status: "completed",
      title: "验收",
      sourceRunId: "manager-run",
    },
  ]);
  expect(groups.get("notice")?.map((message) => message.id)).toEqual([
    "original",
    "dispatch",
    "notice",
    "quoted",
    "answer",
    "unquoted",
    "linked",
    "resumed",
  ]);
  expect(groups.has("other-answer")).toBe(false);
  expect(groups.has("lumo-result-private")).toBe(false);
});

it("preserves links to an earlier run segment while displaying one reply for the run", () => {
  const messages = [
    row("request", "user", "开始验收"),
    row("earlier", "assistant", "整理测试范围", { runId: "check", segmentClosed: true }),
    row("other", "user", "另一个话题"),
    row("latest", "assistant", "验收完成", { runId: "check" }),
    row("quote", "user", "请发报告", {
      blocks: [
        {
          id: "quote",
          type: "text",
          text: "引用",
          textReference: { sessionId: "manager", messageId: "earlier" },
        },
      ],
    }),
  ];
  expect(earlierLumoReplies(messages).get("earlier")).toBe("latest");
  const related = lumoDiscussions("manager", messages, []);
  expect(related.get("latest")?.map((item) => item.id)).toEqual(["request", "latest", "quote"]);
  expect(related.has("other")).toBe(false);
});

it("keeps one card per work item across dispatch, progress and automatic summaries", () => {
  const task: LumoWork = {
    id: "task",
    title: "筛选验收",
    kind: "task",
    status: "completed",
    stage: "review",
    agentId: "qa",
    sourceRunId: "dispatch",
  };
  const next = { ...task, id: "next", sourceRunId: "resume", status: "running" };
  const legacy = { ...task, id: "legacy", sourceRunId: undefined };
  const messages = [
    row("segment", "assistant", "", {
      runId: "dispatch",
      segmentClosed: true,
      lumoWorkIds: [legacy.id],
    }),
    row("first-progress", "assistant", "正在验收", { lumoWorkIds: [task.id] }),
    row("dispatch-reply", "assistant", "我已安排验收", { runId: "dispatch" }),
    row("delivery", "assistant", "已交付", { lumoWorkIds: [task.id, legacy.id] }),
    row("summary", "assistant", "", {
      runId: "resume",
      status: "thinking",
      lumoWorkIds: [task.id],
    }),
  ];
  expect(lumoWorkByMessage(messages, [task, next, legacy], earlierLumoReplies(messages))).toEqual(
    new Map([
      ["dispatch-reply", [task, legacy]],
      ["summary", [next]],
    ]),
  );
  const recentHistory = messages.slice(3);
  expect(lumoWorkByMessage(recentHistory, [task, legacy])).toEqual(
    new Map([["delivery", [task, legacy]]]),
  );
});

it("removes obsolete directions from legacy host notices in the chat summary", () => {
  const text = "「筛选验收」已交付，等你验收。结果就在下方任务里。";
  const notice = row("lumo-progress-saved", "assistant", text, {
    lumoProgress: true,
    lumoWorkIds: ["task"],
  });
  expect(lumoSummary(notice)).toBe("「筛选验收」已交付，等你验收。");
  expect(lumoSummary({ ...notice, id: "lumo-update-written-by-agent" })).toBe(text);
});

it("hides routine lifecycle notices while keeping actionable Lumo updates", () => {
  const started = row(
    "lumo-progress-started",
    "assistant",
    "「筛选验收」已经开工，我会跟进结果。",
    {
      lumoProgress: true,
      lumoReplyTo: "request",
      lumoWorkIds: ["task"],
    },
  );
  const review = row("lumo-progress-review", "assistant", "「筛选验收」已交付，等你验收。", {
    lumoProgress: true,
    lumoWorkIds: ["task"],
  });
  const question = row("lumo-progress-question", "assistant", "「筛选验收」有个问题需要你回答。", {
    lumoProgress: true,
    lumoWorkIds: ["task"],
  });
  expect(isRoutineLumoProgress(started)).toBe(true);
  expect(isRoutineLumoProgress(review)).toBe(true);
  expect(isRoutineLumoProgress(question)).toBe(false);
  const quoted = row("quoted", "user", "我来处理", {
    blocks: [
      {
        id: "quote",
        type: "text",
        text: "回复交付",
        textReference: { sessionId: "manager", messageId: review.id },
      },
    ],
  });
  const request = row("request", "user", "核对筛选");
  const messages = [request, started, review, question, quoted];
  const grouped = lumoDiscussions("manager", messages, []);
  expect(grouped.get("quoted")?.map((message) => message.id)).toEqual([
    request.id,
    question.id,
    quoted.id,
  ]);
  expect(grouped.has(review.id)).toBe(false);
});
