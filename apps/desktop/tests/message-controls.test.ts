import { expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExecutionTrace } from "../src/components/ExecutionTrace";
import { agentFailureGuidance, agentFailureText } from "../src/lib/agent-health";
import type { Message, ToolBlock } from "../src/lib/types";
import {
  lumoRelatedMessageId,
  messageFailureText,
  visibleAssistantText,
  visibleConversationMessages,
  stoppedPendingRecord,
} from "@lumo/protocol/message-text";

test("keeps the assistant update and hides the internal task receipt from chat history", () => {
  const user = { id: "real-user", role: "user", text: "继续原任务" };
  const internal = { id: "lumo-result-stamp", role: "user", text: "[Lumo 子任务回执] {}" };
  const update = { id: "lumo-answer-stamp", role: "assistant", text: "交付已准备好，等待审核" };
  expect(visibleConversationMessages([user, internal, update])).toEqual([user, update]);
});

test("hides provider thinking tags in live and stopped replies while preserving code examples", () => {
  expect(visibleAssistantText("parallel.</think:6124c78e>")).toBe("parallel.");
  expect(visibleAssistantText("<think:6124c78e>内部内容</think:6124c78e>核对完成。")).toBe(
    "核对完成。",
  );
  expect(visibleAssistantText("<think>内部内容</think>结果")).toBe("结果");
  expect(visibleAssistantText("开始。<think:6124c78e>尚在输出")).toBe("开始。");
  expect(visibleAssistantText("保留正文</think:6124")).toBe("保留正文");
  const code = "`</think:6124c78e>`\n~~~xml\n<think>示例</think>\n~~~";
  expect(visibleAssistantText(code)).toBe(code);
});

test("host controls are absent from assistant prose without discarding surrounding results", () => {
  expect(
    visibleAssistantText(
      '完成复核。\n<lumo-team>{"state":"waiting","reason":"需授权","tasks":[]}</lumo-team>\n下一步说明。',
    ),
  ).toBe("完成复核。\n\n下一步说明。");
  expect(visibleAssistantText("交付已完成。\n<lumo-goal>complete</lumo-goal>")).toBe(
    "交付已完成。",
  );
  expect(visibleAssistantText("<lumo-team>{bad JSON}</lumo-team>结果")).toBe("结果");
  expect(
    visibleAssistantText("已检查组件。\n<lumo-title>分析短路数据页日期筛选范围</lumo-title>\n正文"),
  ).toBe("已检查组件。\n\n正文");
});

test("streaming control prefixes and bodies never flash raw metadata", () => {
  for (const tag of [
    '<lumo-team>{"tasks":[]}</lumo-team>',
    "<lumo-goal>continue</lumo-goal>",
    "<lumo-title>日期筛选范围</lumo-title>",
  ]) {
    for (let length = 6; length <= tag.length; length++)
      expect(visibleAssistantText("结果\n" + tag.slice(0, length))).toBe("结果");
  }
});

test("literal code samples and unrelated custom elements remain visible", () => {
  for (const source of [
    "`<lumo-goal>complete</lumo-goal>`",
    "```xml\n<lumo-team>{}</lumo-team>\n```",
    "~~~html\n<lumo-goal>blocked</lumo-goal>\n~~~",
    "```xml\n<lumo-team>",
    "<lumo-widget>用户组件</lumo-widget>",
  ])
    expect(visibleAssistantText(source)).toBe(source);
  expect(visibleAssistantText("`sample`\n<lumo-goal>blocked</lumo-goal>")).toBe("`sample`");
  expect(visibleAssistantText("`<lumo-title>示例</lumo-title>`")).toBe(
    "`<lumo-title>示例</lumo-title>`",
  );
});

test("preserves long plain ranges around controls, unmatched markup, and code", () => {
  const paragraph = "保留完整正文 👩‍💻  with Unicode spacing\n".repeat(1024);
  const code = "`<lumo-related>sample</lumo-related>`";
  const text = paragraph + code + " ~ < " + paragraph + "<lumo-related>actual</lumo-related>\n";
  expect(visibleAssistantText(text)).toBe((paragraph + code + " ~ < " + paragraph).trimEnd());
  expect(lumoRelatedMessageId(text)).toBe("actual");
  expect(visibleAssistantText(text + "</thi", true)).toBe(visibleAssistantText(text));
});

test("hides automatic task protocol while keeping quoted examples", () => {
  expect(visibleAssistantText("成果已保存。\n<lumo-task>review</lumo-task>")).toBe("成果已保存。");
  expect(visibleAssistantText("`<lumo-task>continue</lumo-task>`")).toBe(
    "`<lumo-task>continue</lumo-task>`",
  );
});

test("keeps dense markup while hiding partial thinking tags at the end of a stream", () => {
  const body = "正文 <em>Hello</em> <table>结果</table>\n".repeat(2048);
  for (const suffix of ["<Th", "</ThIn", "</THINK"])
    expect(visibleAssistantText(body + suffix, true)).toBe(body.trimEnd());
  expect(visibleAssistantText(body + "<thinker>", true)).toBe(body + "<thinker>");
});

test("uses the canonical execution diagnostic while preserving legacy explicit error blocks", () => {
  expect(messageFailureText({ status: "error", sendError: "  队列已满  " })).toBe("队列已满");
  expect(messageFailureText({ status: "completed", sendError: "旧错误" })).toBeUndefined();
  expect(
    messageFailureText({
      status: "error",
      blocks: [
        { type: "text", text: "阶段成果。" },
        { type: "text", text: "电脑响应超时", status: "error" },
      ],
    }),
  ).toBe("电脑响应超时");
  expect(
    messageFailureText({ status: "error", blocks: [{ type: "text", text: "阶段成果。" }] }),
  ).toBeUndefined();
});

test("retains INVALID_ARGUMENT and only safe field paths from a structured provider error", () => {
  const message = "Request contains an invalid argument.";
  const error = {
    error: {
      code: 400,
      status: "INVALID_ARGUMENT",
      message,
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.BadRequest",
          fieldViolations: [
            { field: "contents[1].parts[0].inline_data", description: "Do not echo request data" },
            { field: "tools[0].function_declarations" },
            { field: "tools[0].function_declarations" },
            { field: "invalid path with private payload" },
          ],
        },
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          fieldViolations: [{ field: "ignored" }],
        },
      ],
    },
  };
  const diagnostic = agentFailureText(JSON.stringify(error));
  expect(diagnostic).toBe(
    `INVALID_ARGUMENT · ${message}（涉及字段 contents[1].parts[0].inline_data、tools[0].function_declarations）`,
  );
  expect(agentFailureGuidance(diagnostic)).toContain("检查模型配置、附件或工具参数");
  expect(agentFailureText({ status: "INVALID_ARGUMENT", message: "Invalid model setting" })).toBe(
    "INVALID_ARGUMENT · Invalid model setting",
  );
  expect(agentFailureGuidance(message)).toContain("模型服务拒绝了本次请求");
  expect(
    agentFailureGuidance(agentFailureText({ code: 400, message: "Bad Request" })),
  ).toBeUndefined();
});

test("reads a provider rejection from a stored ACP error and guides review after tool activity", () => {
  const rejection = "INVALID_ARGUMENT (code 400): Request contains an invalid argument.";
  const sendError = JSON.stringify({
    code: -32603,
    message: "Internal error",
    data: { details: rejection },
  });
  const diagnostic = agentFailureText(messageFailureText({ status: "error", sendError }));
  expect(diagnostic).toBe(rejection);
  expect(agentFailureGuidance(diagnostic, true)).toContain("先核对执行记录和文件变更");
  expect(agentFailureText({ code: -32603, message: "Internal error", data: "other detail" })).toBe(
    "Internal error",
  );
});

test("labels terminal run failure separately from failed tools in a completed run", () => {
  const tool: ToolBlock = { id: "tool", type: "tool", text: "{}", status: "completed" };
  const message: Message = {
    id: "reply",
    role: "assistant",
    name: "Agent",
    time: 1_000,
    finishedAt: 2_000,
    blocks: [tool],
    status: "error",
  };
  const summary = (entry: Message, block: ToolBlock) =>
    renderToStaticMarkup(
      createElement(ExecutionTrace, { message: entry, blocks: [block], sessionId: "s" }),
    );
  expect(summary(message, tool)).toContain("执行失败 · 1 项操作 · 1 秒");
  const completed = { ...message, status: "completed" as const };
  expect(summary(completed, tool)).toContain("已完成 · 1 项操作 · 1 秒");
  expect(summary(completed, { ...tool, status: "failed" })).toContain("执行记录 · 1 项操作 · 1 秒");
});

test("marks a stopped stream as waiting for its durable terminal record", () => {
  expect(
    stoppedPendingRecord({
      status: "thinking",
      agentHealth: { state: "stopped_pending_record" },
    }),
  ).toBe(true);
  expect(
    stoppedPendingRecord({
      status: "error",
      agentHealth: { state: "stopped_pending_record" },
    }),
  ).toBe(false);
});

test("hides only a legacy Lumo copy of a failed Agent diagnostic in the same turn", () => {
  const messages = [
    { id: "user", role: "user", text: "继续" },
    {
      id: "agent",
      role: "assistant",
      status: "error",
      sendError: "没有可执行槽位",
      blocks: [
        { type: "text", text: "已保留阶段成果。" },
        { type: "text", text: "没有可执行槽位" },
      ],
    },
    {
      id: "duplicate",
      role: "system",
      name: "Lumo",
      blocks: [{ type: "text", text: "Error: 没有可执行槽位" }],
    },
    { id: "other", role: "system", name: "Lumo", text: "项目准备失败" },
    { id: "new-user", role: "user", text: "下一轮" },
    { id: "new-failure", role: "system", name: "Lumo", text: "没有可执行槽位" },
  ];
  expect(visibleConversationMessages(messages).map((message) => message.id)).toEqual([
    "user",
    "agent",
    "other",
    "new-user",
    "new-failure",
  ]);
  const distinct = messages.filter((message) => message.id !== "duplicate");
  expect(visibleConversationMessages(distinct)).toBe(distinct);
});

test("normalizes a legacy launch diagnostic for presentation without changing history", () => {
  const messages = [
    { id: "user", role: "user", status: "error", text: "继续" },
    {
      id: "agent",
      role: "assistant",
      status: "error",
      blocks: [
        { type: "text", text: "阶段成果。" },
        { type: "text", text: "Error: 没有可执行槽位" },
      ],
    },
    { id: "duplicate", role: "system", name: "Lumo", text: "没有可执行槽位" },
  ];
  const visible = visibleConversationMessages(messages);
  expect(visible).toHaveLength(2);
  expect(messageFailureText(visible[1])).toBe("Error: 没有可执行槽位");
  expect(messages[1]).not.toHaveProperty("sendError");
  expect(visible[1].blocks).toBe(messages[1].blocks);
  const withAttachment = [...messages.slice(0, 2), { ...messages[2], attachments: [{}] }];
  expect(visibleConversationMessages(withAttachment)).toBe(withAttachment);
});
