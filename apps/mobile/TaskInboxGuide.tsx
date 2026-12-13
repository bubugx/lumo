import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { colors } from "./mobile-theme";

export function TaskInboxGuide() {
  return (
    <View style={s.guide}>
      <Text style={s.title}>任务如何进入收件箱</Text>
      <Text style={s.body}>各类入口只提交待确认任务。你核对内容、补充执行设置后，再开始实施。</Text>
      <View style={s.section}>
        <Text style={s.heading}>定时检查</Text>
        <Text style={s.body}>
          在“定时任务”中新建或编辑计划，将“输出目标”选择为“任务收件箱”。系统会自动加入提案要求，执行器把有依据的可执行工作逐项提交；没有发现时不创建任务。
        </Text>
        <Text style={s.body}>
          任务保留计划和运行来源。只有提案工具返回任务编号才算接收成功；工具不可用或提交失败时，查看本轮执行结果。原始答复与交付仍保留在计划的执行记录中。
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>外部 MCP / HTTP</Text>
        <Text style={s.body}>
          在电脑“设备与协作 →
          外部接口”开启服务，登记客户端，授权允许的项目和“提交待确认任务”（lumo:propose）。客户端通过
          OAuth / PKCE 获得访问令牌。
        </Text>
        <Text style={s.body}>
          使用 MCP 工具 lumo_propose_task，或向同一服务 POST /v1/task-inbox/items，携带 Bearer
          令牌和以下 JSON：
        </Text>
        <Text selectable style={s.code}>
          {JSON.stringify(
            {
              requestId: "healthcheck-event-123",
              projectId: "已授权的项目 ID",
              title: "排查接口超时",
              instruction: "复现问题，分析原因并修复。",
              evidence: "检查事件或日志摘录",
            },
            null,
            2,
          )}
        </Text>
        <Text style={s.body}>
          同一来源的 requestId
          保持稳定。相同内容重投返回原任务，不同内容会提示冲突。此授权只提交提案，后续实施仍需确认。
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>聊天渠道</Text>
        <Text style={s.body}>
          在电脑“消息通知”中配置渠道，开启聊天任务控制并授权发送者。发送以下命令，收到“已加入任务收件箱”回执后即可在这里核对：
        </Text>
        <Text selectable style={s.code}>
          /propose 整理本周变更，生成发布说明草稿
        </Text>
        <Text style={s.body}>原有 /task 命令继续按既有授权直接执行。</Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>插件与会话工具</Text>
        <Text style={s.body}>
          插件声明并获得 tasks.propose 权限后，调用 lumo.invoke('tasks.propose',{" "}
          {"{ idempotencyKey, draft }"})。draft 包含
          title、instruction、note、workspaceId、agentId、profileId、permissionMode 和 parameters。
        </Text>
        <Text style={s.body}>
          执行会话可以通过 lumo_tools 搜索 task_inbox，加载并调用
          task_inbox_propose。来源由宿主绑定，提案等待你确认。
        </Text>
      </View>
      <View style={s.section}>
        <Text style={s.heading}>接入测试</Text>
        <Text style={s.body}>
          电脑打开“任务收件箱 →
          接入与测试”，可运行定时检查通道测试、外部鉴权与提案接收测试，并查看真实接收回执。测试提案保留在收件箱，可核对后清理；聊天平台的连接与发送测试在“消息通知”中完成。
        </Text>
      </View>
    </View>
  );
}
const s = StyleSheet.create({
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
});
