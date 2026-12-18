import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { TaskInboxItem, TaskSummaryJob } from "../../packages/protocol/task-inbox";
import { call } from "../../apps/desktop/src/lib/bridge";
import { syncHostProjection, useHub } from "../../apps/desktop/src/lib/store";
import { requestSessionTask } from "../../apps/desktop/src/lib/task-inbox";
import {
  dismissTaskSummary,
  refreshTaskSummaries,
  selectTaskSummary,
  summaryRunning,
  useTaskSummaries,
} from "../../apps/desktop/src/lib/task-summaries";
import { useTheme } from "../../apps/desktop/src/lib/theme";

type QA = {
  click: (name: string, root?: ParentNode) => Promise<void>;
  fill: (name: string, text: string) => Promise<void>;
  capture: (name: string) => Promise<void>;
  all: () => Promise<TaskInboxItem[]>;
  until: <T>(fn: () => T | Promise<T>, label: string, timeout?: number) => Promise<NonNullable<T>>;
  errors: string[];
};
const check = (condition: unknown, message: string) => {
  if (!condition) throw Error(message);
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const field = (name: string) =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${name}"]`)!;
const current = () =>
  useTaskSummaries
    .getState()
    .jobs.find((job) => job.id === useTaskSummaries.getState().selectedId)!;
const inlineDraft = () =>
  document.querySelector<HTMLButtonElement>(
    ".execution-float .conversation-task-link button:has(.conversation-task-draft-status)",
  );
async function source(name: string) {
  const session = useHub.getState().newSession("single", "project-a")!;
  useHub.getState().update({
    sessions: useHub.getState().sessions.map((entry) =>
      entry.id !== session.id
        ? entry
        : {
            ...entry,
            name,
            titleStatus: "generated",
            messages: [
              {
                id: "message-" + session.id,
                role: "user",
                name: "用户",
                time: Date.now(),
                blocks: [{ type: "text", text: "请处理" + name + "，检查键盘操作。" }],
              },
            ],
          },
    ),
  });
  await syncHostProjection();
  return useHub.getState().sessions.find((entry) => entry.id === session.id)!;
}

export function taskSummaryChecks(qa: QA) {
  let sourceId = "";
  return {
    async summaryPrepare() {
      const session = await source("登录页面优化");
      sourceId = session.id;
      requestSessionTask(session.id);
      await qa.until(() => current()?.phase === "generating", "real summary generating");
      check(field("任务名称").disabled, "Draft form must wait for generation");
      check(
        document.querySelector('[role="progressbar"]') &&
          document.querySelector('[aria-current="step"]'),
        "Missing accessible progress feedback",
      );
      await qa.capture("summary-generating");
      const id = current().id;
      const background = [
        ...document.querySelectorAll<HTMLButtonElement>(".session-task-form button"),
      ].find((button) => button.textContent === "后台继续")!;
      background.focus();
      return { id, sourceId, readyForNativeEnter: true };
    },
    async summaryBackground() {
      await qa.until(
        () => !document.querySelector('[role="dialog"]'),
        "native Enter sent draft to background",
      );
      const id = useTaskSummaries.getState().jobs[0].id;
      check(
        !document.querySelector('[role="dialog"]'),
        "Background action left blocking dialog open",
      );
      useHub.getState().update({ page: "inbox" });
      await sleep(100);
      check(!document.querySelector(".task-summary-tray"), "A separate progress float remains");
      check(
        useTaskSummaries.getState().jobs.find((job) => job.id === id),
        "Background lost summary state",
      );
      check((await qa.all()).length === 0, "Generating created a task before review");
      useHub.getState().update({ page: "workbench", activeSession: sourceId });
      await qa.until(
        () => inlineDraft()?.textContent?.includes("生成中"),
        "integrated generating status",
      );
      check(
        inlineDraft()!.textContent?.includes("跟进为任务"),
        "Generation replaced the create action",
      );
      await qa.capture("summary-background");
      return { id, sourceId, background: true, taskCount: 0 };
    },
    async summaryReview() {
      await qa.until(
        () => useTaskSummaries.getState().jobs.some((job) => job.phase === "ready"),
        "summary completed in background",
      );
      check(inlineDraft()?.textContent?.includes("待审查"), "Ready summary has no review reminder");
      check((await qa.all()).length === 0, "Ready summary auto-created a task");
      await qa.capture("summary-ready");
      await qa.click(inlineDraft()!.textContent!.trim());
      check(current().sessionId === sourceId, "Review switched source when active page changed");
      await qa.fill("任务名称", "审查后创建的独立事项");
      await qa.fill("任务说明", "补齐登录错误提示并检查键盘操作，保留原有成果。");
      const option = document.querySelector<HTMLInputElement>(
        '.session-task-option input[type="checkbox"]',
      )!;
      check(option.checked, "Whole-conversation draft default should follow original chat");
      option.click();
      await qa.click("稍后审查");
      await qa.click(inlineDraft()!.textContent!.trim());
      check(field("任务名称").value === "审查后创建的独立事项", "Hiding dialog lost review edits");
      check(
        !document.querySelector<HTMLInputElement>(".session-task-option input")!.checked,
        "Hiding dialog lost linkage choice",
      );
      await qa.capture("summary-review");
      await qa.click("确认创建");
      await qa.until(
        () => !document.querySelector('[role="dialog"]'),
        "created draft dialog closes",
      );
      const entries = await qa.all();
      check(
        entries.length === 1 &&
          entries[0].source.sessionId === sourceId &&
          entries[0].state === "pending" &&
          !entries[0].sessionId,
        "Reviewed draft created incorrectly or auto-executed",
      );
      check(!useTaskSummaries.getState().jobs.length, "Created draft was not dismissed");
      return {
        created: entries[0].id,
        sourceId,
        taskCount: 1,
        autoExecuted: false,
        editsPreserved: true,
      };
    },
    async summaryConcurrent() {
      const records: { id: string; sessionId: string; name: string }[] = [];
      for (const name of ["数据库保存优化", "文件列表优化", "排队事项"]) {
        const session = await source(name);
        requestSessionTask(session.id, session.messages[0].id);
        await qa.until(() => current()?.sessionId === session.id, "open source " + name);
        records.push({ id: current().id, sessionId: session.id, name });
        await qa.click("后台继续");
      }
      await qa.until(async () => {
        const jobs = await call<TaskSummaryJob[]>("task_inbox_summary_list");
        return (
          jobs.length === 3 &&
          jobs.some((job) => job.phase === "queued") &&
          jobs.filter((job) => !["queued", "ready", "error", "cancelled"].includes(job.phase))
            .length === 2
        );
      }, "native two-slot summary queue");
      selectTaskSummary(records[2].id);
      await qa.click("停止生成");
      check(current().phase === "cancelled", "Queued job could not stop");
      await qa.click("稍后审查");
      useHub.getState().update({ page: "inbox" });
      await qa.capture("summary-concurrent");
      return { records, maxRunning: 2, queuedStopped: true };
    },
    async summaryRegistry() {
      const other = await source("注册隔离验收");
      const ids = Array.from({ length: 16 }, () => crypto.randomUUID());
      const first = await call<TaskSummaryJob>("task_inbox_summary_start", {
        sessionId: sourceId,
        requestId: ids[0],
      });
      const duplicate = await call<TaskSummaryJob>("task_inbox_summary_start", {
        sessionId: sourceId,
        requestId: ids[0],
      });
      check(first.id === duplicate.id, "Native registration was not idempotent");
      let conflict = false;
      try {
        await call("task_inbox_summary_start", { sessionId: other.id, requestId: ids[0] });
      } catch {
        conflict = true;
      }
      check(conflict, "Same request ID was allowed to change source");
      for (const id of ids.slice(1))
        await call("task_inbox_summary_start", { sessionId: sourceId, requestId: id });
      let bounded = false;
      try {
        await call("task_inbox_summary_start", {
          sessionId: sourceId,
          requestId: crypto.randomUUID(),
        });
      } catch {
        bounded = true;
      }
      check(
        bounded && (await call<TaskSummaryJob[]>("task_inbox_summary_list")).length === 16,
        "Native draft registry exceeded its bound",
      );
      for (const id of ids) await dismissTaskSummary(id);
      check(
        (await call<TaskSummaryJob[]>("task_inbox_summary_list")).length === 0,
        "Closing queued drafts left native entries behind",
      );
      return {
        idempotent: true,
        conflictingSourceRejected: true,
        maxDrafts: 16,
        dismissCancels: true,
      };
    },
    async summaryReload() {
      setTimeout(() => location.reload(), 200);
      return { reloading: true };
    },
    async summaryRecovered({
      records,
    }: {
      records: { id: string; sessionId: string; name: string }[];
    }) {
      await refreshTaskSummaries();
      await qa.until(
        () =>
          records
            .slice(0, 2)
            .every(
              (record) =>
                useTaskSummaries.getState().jobs.find((job) => job.id === record.id)?.phase ===
                "ready",
            ),
        "native jobs recovered after WebView reload",
      );
      for (const record of records.slice(0, 2)) {
        const job = useTaskSummaries.getState().jobs.find((job) => job.id === record.id)!;
        check(
          job.sessionId === record.sessionId &&
            job.title === "整理" + record.name &&
            job.sourceName === record.name,
          "Concurrent result/source contamination",
        );
        check(
          !job.linked && job.messageId,
          "Selected-message recovery lost independent-task semantics",
        );
      }
      check(
        useTaskSummaries.getState().jobs.find((job) => job.id === records[2].id)?.phase ===
          "cancelled",
        "Cancelled queued job was restarted",
      );
      check((await qa.all()).length === 1, "Reload created or executed tasks");
      await qa.capture("summary-recovered");
      for (const record of records) await dismissTaskSummary(record.id);
      return {
        recovered: records.length,
        isolatedSources: true,
        selectedId: useTaskSummaries.getState().selectedId || null,
      };
    },
    async summaryRecovery() {
      const invalid = await source("SUMMARY_INVALID");
      requestSessionTask(invalid.id);
      await qa.until(() => current()?.phase === "error", "invalid draft rejected");
      check(!current().title, "Malformed draft became a title");
      await qa.capture("summary-error");
      useHub.getState().renameSession(invalid.id, "重试后任务");
      await syncHostProjection();
      await qa.click("重新生成");
      await qa.until(() => current()?.phase === "ready", "retry successfully generated");
      check(current().title === "整理重试后任务", "Retry kept invalid prior output");
      await qa.click("取消");
      const stopped = await source("停止的生成");
      requestSessionTask(stopped.id);
      await qa.until(() => current()?.phase === "generating", "started cancel fixture");
      const stoppedId = current().id;
      await qa.click("停止生成");
      await sleep(3800);
      await refreshTaskSummaries();
      check(
        current().id === stoppedId && current().phase === "cancelled",
        "Late completion resurrected cancelled generation",
      );
      await qa.click("自行填写");
      await qa.fill("任务名称", "停止后手动填写");
      await qa.fill("任务说明", "手动填写仍可审查。");
      check(!field("任务名称").disabled, "Manual recovery form remains disabled");
      await qa.capture("summary-cancelled-manual");
      await qa.click("取消");
      check((await qa.all()).length === 1, "Recovery flow created a task without review");
      const layout = await source("布局验收事项");
      requestSessionTask(layout.id);
      await qa.until(() => current()?.phase === "ready", "layout draft");
      await qa.click("稍后审查");
      check(!qa.errors.length, "Summary UI errors: " + qa.errors.join("\n"));
      return {
        malformedRejected: true,
        retry: true,
        cancelledLateResultIgnored: true,
        manualRecovery: true,
        taskCount: 1,
        errors: qa.errors,
      };
    },
    async summaryLayout({
      theme,
      width,
      height,
    }: {
      theme: "light" | "dark";
      width: number;
      height: number;
    }) {
      useTheme.getState().set({ mode: theme });
      await getCurrentWindow().setSize(new LogicalSize(width, height));
      await qa.until(
        () => innerWidth === width && document.documentElement.dataset.theme === theme,
        "summary theme and viewport",
      );
      const tray = document.querySelector(".execution-float")!.getBoundingClientRect();
      check(
        tray.left >= 0 && tray.right <= innerWidth && tray.bottom <= innerHeight,
        "Integrated overview overflows viewport",
      );
      await qa.capture(`summary-inline-${theme}-${width}`);
      check(!document.querySelector(".task-summary-tray"), "Detached summary float returned");
      await qa.click(inlineDraft()!.textContent!.trim());
      const buttons = [
        ...document.querySelectorAll(".session-task-form .modal-actions button"),
      ].map((button) => button.getBoundingClientRect());
      check(
        buttons.every(
          (rect) => rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        ),
        "Summary dialog footer is obscured",
      );
      check(
        document.documentElement.scrollWidth <= innerWidth,
        "Summary form introduces horizontal overflow",
      );
      const animations = [
        ...document.querySelectorAll(".task-summary-track span, .task-summary-status .spin"),
      ].map((node) => getComputedStyle(node).animationName);
      await qa.capture(`summary-review-${theme}-${width}`);
      await qa.click("稍后审查");
      return {
        theme,
        width,
        height,
        footerVisible: true,
        integratedOverviewVisible: true,
        runningJobs: useTaskSummaries.getState().jobs.filter(summaryRunning).length,
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        animations,
        errors: qa.errors,
      };
    },
    async summaryMotion() {
      document.documentElement.dataset.motion = "reduce";
      const session = await source("减少动态效果验收");
      requestSessionTask(session.id);
      await qa.until(() => current()?.phase === "generating", "reduced-motion progress");
      const id = current().id;
      const nodes = [
        ...document.querySelectorAll(".task-summary-track span, .task-summary-status .spin"),
      ];
      check(
        nodes.length === 2 &&
          nodes.every((node) => getComputedStyle(node).animationName === "none"),
        "Explicit reduced-motion setting left progress animating",
      );
      const option = document.querySelector(".session-task-option")!;
      check(
        getComputedStyle(option).display === "flex" &&
          getComputedStyle(option).flexDirection === "row",
        "Summary option was overridden by global label layout",
      );
      check(
        !document
          .querySelector('.task-summary-status [role="status"]')!
          .textContent?.includes("秒"),
        "Elapsed timer must not repeatedly trigger live announcements",
      );
      await qa.capture("summary-reduced-motion");
      await qa.click("后台继续");
      check(
        inlineDraft() &&
          getComputedStyle(inlineDraft()!.querySelector(".spin")!).animationName === "none",
        "Inline generating spinner ignored reduced motion",
      );
      useHub.getState().update({ activityFloatEnabled: false });
      await qa.until(
        () => useTaskSummaries.getState().jobs.find((job) => job.id === id)?.phase === "ready",
        "hidden overview summary completed",
      );
      useHub.getState().update({ activityFloatEnabled: true });
      await qa.until(
        () => inlineDraft()?.textContent?.includes("待审查"),
        "completion updates the original overview entry",
      );
      await qa.capture("summary-reminder-inline");
      await dismissTaskSummary(id);
      document.documentElement.dataset.motion = "system";
      return {
        reducedMotion: true,
        checkboxAligned: true,
        overviewHiddenDuringGeneration: true,
        reviewStatusRestoredInOriginalEntry: true,
        liveRegionExcludesTimer: true,
        errors: qa.errors,
      };
    },
  };
}
