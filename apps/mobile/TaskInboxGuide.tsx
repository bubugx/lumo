import { localize } from "./mobile-copy";
import React from "react";
import { View, Text } from "react-native";
import { createThemedStyles } from "./mobile-theme";

export function TaskInboxGuide() {
  const s = useStyles();
  return (
    <View style={s.guide}>
      <Text style={s.title}>{localize("任务如何进入收件箱", "How tasks reach the inbox")}</Text>
      <Text style={s.body}>
        {localize(
          "你可以在收件箱核对任务，也可以通过外部接口登记正在执行的工作和交付结果。开启自动调度后，待执行任务会自动启动。",
          "Review tasks in Task Inbox or use an external interface to record work in progress and deliverables. Ready tasks start automatically when auto-dispatch is enabled.",
        )}
      </Text>
      <View style={s.section}>
        <Text style={s.heading}>{localize("定时检查", "Scheduled checks")}</Text>
        <Text style={s.body}>
          {localize(
            "在“定时任务”中新建或编辑计划，将“输出目标”选择为“任务收件箱”。系统会自动加入提案要求，执行器把有依据的可执行工作逐项提交；没有发现时不创建任务。",
            "Create or edit a schedule and set Output destination to Task Inbox. Lumo adds proposal instructions and the Executor submits each actionable finding with evidence. Runs without findings create no tasks.",
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "任务保留计划和运行来源。只有提案工具返回任务编号才算接收成功；工具不可用或提交失败时，查看本轮执行结果。原始答复与交付仍保留在计划的执行记录中。",
            "Tasks retain their originating schedule and run. The proposal is accepted when the proposal tool returns a task ID. If the tool is unavailable or submission fails, review the run's result. The original response and deliverables remain in the schedule's execution history.",
          )}
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>{localize("外部 MCP / HTTP", "External MCP / HTTP")}</Text>
        <Text style={s.body}>
          {localize(
            "在电脑“设备与协作 → 外部接口”开启服务，登记客户端并授权项目和任务权限。客户端通过 OAuth 和 PKCE 获得访问令牌。",
            "On your computer, open Devices & Collaboration → External interfaces. Enable the service, register the client, and grant project and task permissions. The client obtains an access token through OAuth and PKCE.",
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "自建服务或脚本可使用同一 Bearer 令牌调用 MCP 工具 lumo_propose_task 或 POST /v1/task-inbox/items。下面的示例将交付登记为待审核。",
            "A service or script can use the same Bearer token with the MCP tool lumo_propose_task or POST /v1/task-inbox/items. The example records a deliverable for review.",
          )}
        </Text>
        <Text selectable style={s.code}>
          {JSON.stringify(
            {
              requestId: "healthcheck-event-123",
              projectId: localize("已授权的项目 ID", "Authorized project ID"),
              title: localize("验收接口超时排查结论", "Verify the API timeout investigation"),
              instruction: localize(
                "核对超时原因与影响范围。",
                "Review the cause of the timeout and its impact.",
              ),
              stage: "review",
              evidence: localize(
                "已完成排查，结果见检查报告 #123。",
                "Investigation complete. See inspection report #123.",
              ),
            },
            null,
            2,
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "“提交任务”（lumo:propose）支持省略 stage，或指定待澄清（clarify）和待执行（ready）。指定 ready 时填写已配置的 agentId。",
            "Submit task (lumo:propose) accepts an optional stage of clarify or ready. For ready, provide the agentId of a configured Agent.",
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "“登记外部任务进度与交付”（lumo:task-record）支持执行中（running）、待审核（review）和已完成（done），需要填写 evidence。用回执的 stage 查看阶段。重试时保持 requestId 和其他参数一致。",
            "Record external progress and deliverables (lumo:task-record) supports running, review, and done. Include evidence. Read stage from the receipt. Keep the same requestId and parameters when retrying.",
          )}
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>{localize("聊天渠道", "Chat channels")}</Text>
        <Text style={s.body}>
          {localize(
            "在电脑“消息通知”中配置渠道，开启聊天任务控制并授权发送者。发送以下命令，收到“已加入任务收件箱”回执后即可在这里核对：",
            "On your computer, configure a channel in Notifications, enable chat task controls, and authorize the sender. Send the following command and check the task here after receiving the Task Inbox receipt:",
          )}
        </Text>
        <Text selectable style={s.code}>
          {localize(
            "/propose 整理本周变更，生成发布说明草稿",
            "/propose Summarize this week's changes and draft release notes",
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "原有 /task 命令继续按既有授权直接执行。",
            "The existing /task command continues to execute directly under its current permissions.",
          )}
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>
          {localize("插件与会话工具", "Plugins and conversation tools")}
        </Text>
        <Text style={s.body}>
          {localize(
            "插件声明并获得 tasks.propose 权限后，调用 lumo.invoke('tasks.propose',",
            "After declaring and receiving tasks.propose permission, a plugin can call lumo.invoke('tasks.propose',",
          )}{" "}
          {"{ idempotencyKey, draft }"}
          {localize(
            ")。draft 包含 title、instruction、note、workspaceId、agentId、profileId、permissionMode 和 parameters。",
            "). The draft contains title, instruction, note, workspaceId, agentId, profileId, permissionMode, and parameters.",
          )}
        </Text>
        <Text style={s.body}>
          {localize(
            "执行会话可以通过 lumo_tools 搜索 task_inbox，加载并调用 task_inbox_propose。宿主会记录任务来源。",
            "In an execution conversation, use lumo_tools to find task_inbox, then load and call task_inbox_propose. The host records the source.",
          )}
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>{localize("接入测试", "Integration tests")}</Text>
        <Text style={s.body}>
          {localize(
            "电脑打开“任务收件箱 → 接入与测试”，可运行定时检查通道测试、外部鉴权与提案接收测试，并查看真实接收回执。测试提案保留在收件箱，可核对后清理；聊天平台的连接与发送测试在“消息通知”中完成。",
            "On your computer, open Task Inbox → Setup & testing to test scheduled checks, external authorization, and proposal intake, then view the actual receipts. Test proposals stay in the inbox for review and cleanup. Test chat connections and sending under Notifications.",
          )}
        </Text>
      </View>
    </View>
  );
}
const useStyles = createThemedStyles(({ colors }) => ({
  guide: { gap: 12, paddingBottom: 20 },
  title: { fontSize: 18, fontWeight: "600", color: colors.text, lineHeight: 27 },
  section: { gap: 10, paddingTop: 16 },
  heading: { fontSize: 13, fontWeight: "600", color: colors.text },
  body: { fontSize: 12, lineHeight: 21, color: colors.secondary },
  code: {
    fontSize: 11,
    lineHeight: 19,
    padding: 12,
    backgroundColor: colors.canvas,
    color: colors.text,
    borderRadius: 7,
  },
}));
