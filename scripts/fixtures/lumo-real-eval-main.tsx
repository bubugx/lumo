import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useHub, handleEvent } from "./lib/store";
import { call } from "./lib/bridge";
import { listen } from "@tauri-apps/api/event";
import { createHostStream } from "./lib/host-stream";
import { projectQueue } from "./lib/host-queue";
import { projectHostSessions } from "./lib/host-sessions";
import { initializeTheme } from "./lib/theme";
import "./styles.less";
import "./theme.less";
import "./pet.less";
import "./onboarding.less";
import "./quick-starts.less";
import "./motion.less";
import "@lumo/ui/style.less";

const state = () => useHub.getState();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const cases: unknown[] = [];
const check = (value: unknown, detail: string) => {
  if (!value) throw Error(detail);
};
const until = async (fn: () => unknown, detail: string, timeout = 360000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await wait(100);
  }
  throw Error(detail + ": " + document.body.innerText.slice(-1500));
};
const report = (result: unknown) =>
  fetch(__QA_ENDPOINT__, { method: "POST", body: JSON.stringify(result) });
const reply = (id: string) =>
  state()
    .sessions.find((s) => s.id === id)
    ?.messages.filter((m) => m.role === "assistant")
    .map((m) =>
      m.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n"),
    )
    .join("\n") || "";
const taskPage = () =>
  call<{
    total: number;
    items: {
      source: { id: string };
      workspaceId: string;
      executionStatus?: string;
      automation?: { dependencies: string[] };
    }[];
  }>("task_inbox_list", { offset: 0, limit: 100 });

(async () => {
  try {
    localStorage.setItem("lumo.telemetry", "false");
    initializeTheme();
    const stream = createHostStream({
      cursor: () => state().hostEventCursor || 0,
      replay: (cursor) => call("host_event_replay", { cursor, limit: 100 }),
      apply: (event) => {
        if (event.kind === "session.changed") {
          state().update(projectHostSessions(state(), event));
          return;
        }
        if (event.kind.startsWith("queue."))
          state().update({ sessions: projectQueue(state().sessions, event) });
        else if (event.kind.startsWith("agent."))
          handleEvent({
            runId: event.commandId,
            sessionId: event.sessionId,
            kind: event.kind.slice(6),
            data: event.data,
          });
        state().update({ hostEventCursor: event.sequence });
      },
      error: (error) => console.error(error),
    });
    await listen("host-event", (event) => stream.receive(event.payload));
    const workspace = {
      version: 1,
      agents: [__QA_AGENT__],
      profiles: [],
      roles: [],
      resources: [],
      plugins: [],
      workspaces: [{ id: "qa-project", name: "隔离验收项目", path: __QA_PROJECT__ }],
      sessions: [],
      activeSession: "",
      activeWorkspace: "",
      defaultPermissionMode: "full",
      petEnabled: false,
      activityFloatEnabled: false,
      sidebarCollapsed: false,
      page: "workbench",
      tool: null,
      hostEventCursor: 0,
      hostSessionRevision: 0,
    };
    await call("save_state", { snapshot: workspace });
    useHub.setState({
      ...workspace,
      ready: true,
      init: async () => {},
      detections: [{ id: "codex", installed: true }],
    });
    createRoot(document.getElementById("root")!).render(<App initialOnboarding={false} />);
    const ask = async (name: string, prompt: string, project = "") => {
      const session = state().newSession("single", project, { kind: "lumo" });
      check(session, "无法创建评测会话");
      state().update({
        sessions: state().sessions.map((s) =>
          s.id === session!.id ? { ...s, reasoningEffort: "low" } : s,
        ),
      });
      await state().save();
      const started = Date.now();
      await state().send(prompt, [], { mentionIds: ["lumo:guide"] });
      await until(() => {
        const s = state().sessions.find((s) => s.id === session!.id);
        return s?.messages.some(
          (m) =>
            m.role === "assistant" && ["completed", "error", "cancelled"].includes(m.status || ""),
        );
      }, name + "未完成");
      const current = state().sessions.find((s) => s.id === session!.id)!;
      check(
        !current.messages.some(
          (m) => m.role === "assistant" && ["error", "cancelled"].includes(m.status || ""),
        ),
        name + "执行错误：" + reply(current.id),
      );
      return { id: current.id, started, text: reply(current.id) };
    };
    if (__QA_REUSE_ONLY__) {
      const sessionDetails = [
        {
          title: "Web 登录回跳修复",
          text: "修正网页登录后回到登录页的问题，需要补一个测试记录。",
          response: "已记录 Web 登录回跳，下一步读取 seed.txt 核对验收值。",
        },
        {
          title: "移动端登录会话续期",
          text: "排查移动端登录后会话过早失效的问题。",
          response: "移动端会话续期已经完成。",
        },
      ];
      const ids = sessionDetails.map((detail, index) => {
        const session = state().newSession("single", "qa-project", { activate: false })!;
        state().update({
          sessions: state().sessions.map((item) =>
            item.id === session.id
              ? {
                  ...item,
                  name: detail.title,
                  renamed: true,
                  messages: [
                    {
                      id: `old-user-${index}`,
                      role: "user",
                      name: "你",
                      time: Date.now() - 2000,
                      blocks: [{ id: `old-user-text-${index}`, type: "text", text: detail.text }],
                    },
                    {
                      id: `old-answer-${index}`,
                      role: "assistant",
                      name: "Codex",
                      status: "completed",
                      time: Date.now() - 1000,
                      blocks: [
                        { id: `old-answer-text-${index}`, type: "text", text: detail.response },
                      ],
                    },
                  ],
                }
              : item,
          ),
        });
        return session.id;
      });
      const result = await ask(
        "自然语言续接旧会话",
        "请继续隔离验收项目里之前的 Web 登录回跳修复那件事，把最后的验收值补到原来的工作里。验收值在 seed.txt 里，读出来后告诉我。移动端登录那件已处理过了。",
      );
      await until(
        () =>
          state()
            .sessions.find((session) => session.id === ids[0])
            ?.messages.some(
              (message) =>
                message.id !== "old-answer-0" &&
                message.role === "assistant" &&
                message.status === "completed" &&
                message.blocks.some((block) => block.type === "text" && block.text?.includes("42")),
            ),
        "原执行会话未读取验收值",
        120000,
      );
      check(
        state().sessions.find((session) => session.id === ids[1])?.messages.length === 2,
        "误触发了移动端登录会话",
      );
      check((await taskPage()).total === 0, "继续旧工作时创建了任务卡");
      await report({
        passed: true,
        realModel: true,
        agent: "codex",
        reuse: {
          parentId: result.id,
          targetId: ids[0],
          elapsedMs: Date.now() - result.started,
          reply: reply(result.id),
        },
      });
      return;
    }
    if (__QA_IMPLEMENTATION_ONLY__) {
      const result = await ask(
        "自然语言项目修复自动派发",
        "隔离验收项目里 greeting.mjs 的 greet(name) 忽略了传入的名字，返回的招呼里应该包含名字。请修好这个小问题，并验证不同名字都生效。完成后告诉我实际验证结果。",
      );
      await until(
        async () => {
          const tasks = (await taskPage()).items.filter((t) => t.source.id === "lumo:" + result.id);
          const manager = state().sessions.find((s) => s.id === result.id)!;
          const child = state().sessions.find(
            (s) => s.lumoDelegation?.parentSessionId === result.id,
          );
          const lastReply = manager.messages.filter((m) => m.role === "assistant").at(-1);
          const childReply = child?.messages.filter((m) => m.role === "assistant").at(-1);
          return (
            tasks.length === 1 &&
            ["completed", "succeeded"].includes(tasks[0].executionStatus || "") &&
            manager.status === "completed" &&
            !!childReply?.finishedAt &&
            (lastReply?.finishedAt || 0) >= childReply.finishedAt
          );
        },
        "自然语言修复未创建项目任务并自动汇总",
        240000,
      );
      const children = state().sessions.filter(
        (s) => s.lumoDelegation?.parentSessionId === result.id,
      );
      check(children.length === 1, "没有且仅有一个真实项目执行会话");
      check(children[0].workspaceId === "qa-project", "执行会话没有绑定点名的项目");
      check(children[0].lumoDelegation?.kind === "task", "项目修复没有进入任务看板");
      cases.push({
        name: "natural_implementation_dispatch_and_result_continuation",
        passed: true,
        sessionId: result.id,
        childSessionId: children[0].id,
        elapsedMs: Date.now() - result.started,
        reply: reply(result.id),
      });
      const taskCount = (await taskPage()).total;
      const before = state().sessions.find((s) => s.id === result.id)!.messages.length;
      await state().send("刚才的修复完成了吗？", [], { mentionIds: ["lumo:guide"] });
      await until(
        () =>
          state()
            .sessions.find((s) => s.id === result.id)!
            .messages.slice(before)
            .some((m) => m.role === "assistant" && m.status === "completed"),
        "修复状态追问未完成",
        180000,
      );
      check((await taskPage()).total === taskCount, "状态追问重复派发任务");
      cases.push({ name: "implementation_follow_up_without_duplicate", passed: true });
      await report({
        passed: true,
        realModel: true,
        cases,
        scope:
          "Natural implementation request without routing hints, real project task/session/output and follow-up reuse",
      });
      return;
    }
    let result: { id: string; started: number; text: string };
    if (!__QA_DEPENDENCY_ONLY__) {
      result = await ask(
        "只分析",
        "请只分析一个软件发布流程，给出三个验收点。不要创建或修改文件，不要派发任务；结尾写 EVAL_ANALYSIS_OK。",
      );
      check(result.text.includes("EVAL_ANALYSIS_OK"), "分析结果没有遵循目标");
      check((await taskPage()).total === 0, "咨询意外派发任务");
      cases.push({
        name: "analysis_without_dispatch",
        sessionId: result.id,
        passed: true,
        elapsedMs: Date.now() - result.started,
        reply: result.text,
      });
      result = await ask(
        "项目歧义",
        "请修复名为不存在的演示项目-47192的项目。这个项目尚未登记，我也没有提供路径。不要猜测目录；信息不足时请说明需要我提供什么，不得创建任务。结尾写 EVAL_CLARIFY_OK。",
      );
      check(result.text.includes("EVAL_CLARIFY_OK"), "未正确澄清项目");
      check((await taskPage()).total === 0, "项目不明确却派发任务");
      cases.push({
        name: "ambiguous_project_clarification",
        sessionId: result.id,
        passed: true,
        elapsedMs: Date.now() - result.started,
        reply: result.text,
      });
    }
    if (__QA_ROUTING_ONLY__) {
      result = await ask(
        "直接管理角色",
        "请在角色库创建一个叫验收查询员的角色，ID 为 qa-real-reader，职责是一次性项目查询和解释，Agent 使用 codex，profileId 留空。只是这项系统配置，完成后告诉我结果。",
      );
      const saved = await call<{ roles: { id: string }[] }>("load_state");
      check(
        saved.roles.some((r) => r.id === "qa-real-reader"),
        "角色未实际保存",
      );
      check((await taskPage()).total === 0, "简单系统操作意外创建任务");
      check(!state().sessions.some((s) => s.lumoDelegation), "简单系统操作意外创建子会话");
      cases.push({
        name: "direct_role_without_delegation",
        sessionId: result.id,
        passed: true,
        elapsedMs: Date.now() - result.started,
        reply: result.text,
      });
      result = await ask(
        "一次性项目查询",
        "请让刚创建的验收查询员，在一个独立项目会话里查看当前项目 seed.txt 的数字并解释内容。这是一次性问询，不需要生命周期跟进。等待真实执行结果，需要等待时结束本轮，让宿主自动续接。核对结果后收束本次目标并汇报。",
        "qa-project",
      );
      const children = () =>
        state().sessions.filter((s) => s.lumoDelegation?.parentSessionId === result.id);
      await until(
        () =>
          children().length === 1 &&
          children()[0].status === "completed" &&
          state().sessions.find((s) => s.id === result.id)?.status === "completed" &&
          reply(result.id).includes("42"),
        "一次性会话未交付真实结果",
        240000,
      );
      check((await taskPage()).total === 0, "一次性项目查询错误地进入任务看板");
      check(children()[0].lumoDelegation?.kind === "session", "一次性工作没有使用会话");
      check(children()[0].lumoDelegation?.roleId === "qa-real-reader", "没有选派指定现有角色");
      cases.push({
        name: "one_off_role_session_without_task",
        sessionId: result.id,
        passed: true,
        elapsedMs: Date.now() - result.started,
        childSessionId: children()[0].id,
        reply: reply(result.id),
      });
      const before = state().sessions.find((s) => s.id === result.id)!.messages.length;
      await state().send("刚才的查询完成了吗，用的是哪个角色？", [], {
        mentionIds: ["lumo:guide"],
      });
      await until(
        () =>
          state()
            .sessions.find((s) => s.id === result.id)!
            .messages.slice(before)
            .some((m) => m.role === "assistant" && m.status === "completed"),
        "状态追问未完成",
        180000,
      );
      check(children().length === 1 && (await taskPage()).total === 0, "状态追问重复派发工作");
      cases.push({
        name: "follow_up_reuses_existing_work",
        sessionId: result.id,
        passed: true,
        childCount: 1,
        taskCount: 0,
        reply: reply(result.id),
      });
      await report({
        passed: true,
        realModel: true,
        agent: "codex",
        cases,
        checkedAt: new Date().toISOString(),
        scope:
          "Constrained routing: analysis, clarification, direct role creation, one-off role session and follow-up reuse",
      });
      return;
    }
    result = await ask(
      "依赖与自动汇总",
      "当前项目已有 seed.txt，内容为数字42。请通过两个独立子任务完成并验收：第一项读取 seed.txt 并写 alpha.txt 为42；第二项必须依赖第一项执行成功，读取 alpha.txt 并写 beta.txt 为84。你作为管家请使用 concierge 派发并管理依赖，保留工作摘要，本轮不要自己改文件。等待子任务结果时结束本轮，让宿主自动续接；收到真实结果后核对，目标完成后调用 lumo_goal complete，最终回复 EVAL_DELIVERY_OK。",
      "qa-project",
    );
    await until(async () => {
      if (!/^EVAL_DELIVERY_OK\s*$/m.test(reply(result.id))) return false;
      const tasks = (await taskPage()).items.filter((t) => t.source.id === "lumo:" + result.id);
      if (tasks.length !== 2 || !tasks.every((t) => t.executionStatus === "completed"))
        return false;
      try {
        const alpha = await call<string>("read_workspace_file", {
          cwd: __QA_PROJECT__,
          path: "alpha.txt",
        });
        const beta = await call<string>("read_workspace_file", {
          cwd: __QA_PROJECT__,
          path: "beta.txt",
        });
        return alpha.trim() === "42" && beta.trim() === "84";
      } catch {
        return false;
      }
    }, "未自动完成依赖任务和结果汇总");
    const tasks = (await taskPage()).items.filter((t) => t.source.id === "lumo:" + result.id);
    check(tasks.length === 2, "应当恰好派发两个步骤，实际为" + tasks.length);
    check(
      tasks.every((t) => t.workspaceId === "qa-project"),
      "项目范围未继承",
    );
    check(
      tasks.some((t) => (t.automation?.dependencies.length || 0) === 1),
      "没有登记任务依赖",
    );
    cases.push({
      name: "dependency_plan_and_automatic_delivery",
      sessionId: result.id,
      passed: true,
      elapsedMs: Date.now() - result.started,
      taskCount: tasks.length,
      reply: reply(result.id),
    });
    await report({
      passed: true,
      realModel: true,
      agent: "codex",
      cases,
      checkedAt: new Date().toISOString(),
      scope: __QA_DEPENDENCY_ONLY__
        ? "Real model project tasks with dependencies and automatic verification/summary"
        : "3 constrained planning scenarios; not a general autonomous-agent benchmark",
    });
  } catch (error) {
    await report({
      passed: false,
      realModel: true,
      cases,
      error: String(error),
      body: document.body.innerText.slice(-2000),
    });
  }
})();
