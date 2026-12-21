import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import type { TaskAutomationSettings, TaskInboxItem } from "../../packages/protocol/task-inbox";
import { taskInboxStage } from "../../packages/protocol/task-inbox";
import { call, uid } from "../../apps/desktop/src/lib/bridge";
import { inboxDraft, taskInbox, saveTaskAutomation } from "../../apps/desktop/src/lib/task-inbox";
import { useTheme } from "../../apps/desktop/src/lib/theme";

type QA = {
  click: (name: string, root?: ParentNode) => Promise<void>;
  fill: (name: string, value: string) => Promise<void>;
  capture: (name: string) => Promise<void>;
  all: () => Promise<TaskInboxItem[]>;
  until: <T>(fn: () => T | Promise<T>, label: string, timeout?: number) => Promise<NonNullable<T>>;
  errors: string[];
  record: (action: "start" | "stop", name: string) => Promise<void>;
};
function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const collapsed = (stage: string) =>
  document.querySelector<HTMLElement>(`[data-collapsed-column="${stage}"]`);
const column = (stage: string) =>
  document.querySelector<HTMLElement>(`[data-board-column="${stage}"]`);
const count = (stage: string) => Number(collapsed(stage)?.querySelector("small")?.textContent);
const popover = () =>
  document.querySelector<HTMLElement>('.inbox-collapsed-popover[data-state="open"]');
const escape = () =>
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-board-column]")].map(
    (node) => node.dataset.boardColumn!,
  );
const completed = (title: string) =>
  taskInbox.create(
    {
      ...inboxDraft(),
      title,
      instruction: "已完成并人工核对的交付记录",
      workspaceId: "project-a",
      agentId: "codex",
    },
    "done",
    uid(),
    "人工核对交付结果通过",
  );

export function taskColumnChecks(qa: QA) {
  const fold = async (label: string) => {
    await qa.click(`${label}列操作`);
    await qa.click("折叠此列");
  };
  let trustedPointers = 0;
  let trustedCards = 0;
  const columnPointerEvents: unknown[] = [];
  for (const type of ["pointerdown", "pointerup", "pointercancel", "lostpointercapture"])
    document.addEventListener(type, (event) => {
      const pointer = event as PointerEvent;
      columnPointerEvents.push({
        type,
        trusted: pointer.isTrusted,
        primary: pointer.isPrimary,
        x: pointer.clientX,
        y: pointer.clientY,
        target: (pointer.target as HTMLElement).className,
      });
      if (columnPointerEvents.length > 20) columnPointerEvents.shift();
    });
  document.addEventListener("pointerdown", (event) => {
    if (event.isTrusted && (event.target as Element).closest("[data-inbox-card]")) trustedCards++;
    if (event.isTrusted && (event.target as Element).closest(".inbox-column-heading"))
      trustedPointers++;
  });
  return {
    async prepareColumnInteractions() {
      await saveTaskAutomation({
        ...(await call<TaskAutomationSettings>("task_automation_settings")),
        enabled: false,
      });
      for (const name of ["甲", "乙", "丙"]) await completed(`折叠验收 · 已完成${name}`);
      await fold("已完成");
      await fold("待审核");
      await qa.until(
        () => count("done") === 3 && count("review") === 0,
        "column interaction fixtures",
      );
      return { completedTasks: 3, folded: ["review", "done"] };
    },
    async prepareColumnCardDrag() {
      await qa.click("已完成折叠列操作");
      await qa.click("展开此列");
      const done = await qa.until(() => column("done"), "expanded completed tasks");
      done.scrollIntoView({ block: "nearest", inline: "end" });
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const cards = [...done.querySelectorAll<HTMLElement>("[data-inbox-card]")];
      const source = cards[1].getBoundingClientRect(),
        target = cards[0].getBoundingClientRect();
      const scale = await getCurrentWindow().scaleFactor(),
        origin = await getCurrentWindow().innerPosition(),
        outer = await getCurrentWindow().outerSize();
      const x = origin.x / scale,
        y = origin.y / scale + outer.height / scale - innerHeight;
      return {
        id: cards[1].dataset.inboxCard,
        trustedCards,
        coordinates: [
          x + source.left + 40,
          y + source.top + 25,
          x + target.left + 40,
          y + target.top + 5,
        ],
      };
    },
    async checkColumnCardDrag({ id, trustedCards: before }: { id: string; trustedCards: number }) {
      await qa.until(
        () =>
          column("done")?.querySelector<HTMLElement>("[data-inbox-card]")?.dataset.inboxCard === id,
        "existing task card drag still changes task order",
      );
      check(
        trustedCards > before && !document.querySelector(".inbox-task-drag-preview"),
        "Card drag must use native input and clear its preview",
      );
      check(
        (await qa.all()).every((task) => taskInboxStage(task) === "done"),
        "Task card reorder changed stages",
      );
      await qa.capture("task-card-drag-regression");
      await fold("已完成");
      return {
        nativeCardDrag: true,
        taskOrderUpdated: true,
        taskStagesPreserved: true,
        completedTasks: 3,
      };
    },
    async prepareCollapsedTaskDrop() {
      await fold("待澄清");
      const entry = await taskInbox.create(
        {
          ...inboxDraft(),
          title: "折叠列拖放验收",
          instruction: "验证任务可以放入折叠的待澄清列",
          workspaceId: "project-a",
          agentId: "codex",
        },
        "ready",
      );
      const source = await qa.until(
        () =>
          document.querySelector<HTMLElement>(
            `[data-board-column="ready"] [data-task-id="${entry.id}"]`,
          ),
        "collapsed drop source card",
      );
      const target = collapsed("clarify");
      check(target, "Collapsed drop target is missing");
      await new Promise((done) => requestAnimationFrame(done));
      const sourceBounds = source.getBoundingClientRect();
      const targetBounds = target.getBoundingClientRect();
      const scale = await getCurrentWindow().scaleFactor();
      const origin = await getCurrentWindow().innerPosition();
      const outer = await getCurrentWindow().outerSize();
      const x = origin.x / scale;
      const y = origin.y / scale + outer.height / scale - innerHeight;
      return {
        id: entry.id,
        trustedCards,
        coordinates: [
          x + sourceBounds.left + sourceBounds.width / 2,
          y + sourceBounds.top + sourceBounds.height / 2,
          x + targetBounds.left + targetBounds.width / 2,
          y + targetBounds.top + targetBounds.height / 2,
        ],
      };
    },
    async checkCollapsedTaskDrop({
      id,
      trustedCards: before,
    }: {
      id: string;
      trustedCards: number;
    }) {
      await qa.until(
        async () => taskInboxStage(await taskInbox.get(id)) === "clarify",
        "task moved into folded stage",
      );
      check(trustedCards > before, "Collapsed drop must use trusted native card input");
      check(!column("clarify"), "Dropping into a folded stage must keep it folded");
      check(
        collapsed("clarify")?.classList.contains("drop-active") === false,
        "Collapsed drop state was not cleared after release",
      );
      check(count("clarify") === 1, "Folded stage count did not update after drop");
      check(
        !document.querySelector(".inbox-task-drag-preview"),
        "Collapsed drop left a task drag preview",
      );
      await qa.capture("collapsed-task-drop");
      await taskInbox.remove([await taskInbox.get(id)]);
      await qa.until(() => count("clarify") === 0, "collapsed drop fixture cleanup");
      await qa.click("查看待澄清列任务");
      await qa.click("展开待澄清列");
      await qa.until(() => column("clarify"), "restore expanded stages after folded drop");
      return {
        nativeInput: true,
        targetStage: "clarify",
        foldedStatePreserved: true,
        countUpdated: true,
        previewCleared: true,
      };
    },
    async prepareColumnDrag({ from, to }: { from: string; to: string }) {
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      useTheme.getState().set({ mode: "light" });
      await qa.until(() => innerWidth === 1440, "column drag viewport");
      const scroller = document.querySelector<HTMLElement>(".inbox-board-scroll")!;
      scroller.scrollLeft = 0;
      await new Promise((done) => requestAnimationFrame(done));
      const source = column(from)!
        .querySelector<HTMLElement>(".inbox-column-handle")!
        .getBoundingClientRect();
      const target = column(to)!.querySelector<HTMLElement>("header")!.getBoundingClientRect();
      const scale = await getCurrentWindow().scaleFactor();
      const origin = await getCurrentWindow().innerPosition();
      const outer = await getCurrentWindow().outerSize();
      const x = origin.x / scale,
        y = origin.y / scale + outer.height / scale - innerHeight;
      const before = order();
      const expected = before.filter((id) => id !== from);
      expected.splice(before.indexOf(to), 0, from);
      return {
        before,
        expected,
        trustedPointers,
        coordinates: [
          x + source.left + source.width / 2,
          y + source.top + source.height / 2,
          x + target.left + target.width / 2,
          y + target.top + target.height / 2,
        ],
      };
    },
    async checkColumnDrag(data: {
      before: string[];
      expected: string[];
      trustedPointers: number;
      cancelled?: boolean;
    }) {
      const expected = data.cancelled ? data.before : data.expected;
      try {
        await qa.until(() => order().join() === expected.join(), "committed column order", 5000);
      } catch (error) {
        throw Error(
          `${error}\n${JSON.stringify({ expected, actual: order(), columnPointerEvents })}`,
        );
      }
      await qa.until(
        () => !document.querySelector(".inbox-column-drag-preview"),
        "column landing animation completed",
      );
      check(
        trustedPointers > data.trustedPointers,
        "Column drag must use trusted native pointer input",
      );
      check(
        !document.querySelector(".inbox-column-drag-preview"),
        "Column gesture left a floating preview",
      );
      const prefs = JSON.parse(localStorage.getItem("lumo.task-board.preferences.v1") || "{}");
      check(
        prefs.order.filter((id: string) => !prefs.hidden.includes(id)).join() === expected.join(),
        "Column order was not saved",
      );
      check(
        (await qa.all()).every((task) => taskInboxStage(task) === "done"),
        "Column drag changed task states",
      );
      if (!data.cancelled) {
        await qa.click("执行中列操作");
        await qa.click("向左移动此列");
        await qa.until(() => order()[0] === "running", "keyboard menu ordering alternative");
      }
      await qa.capture(data.cancelled ? "column-drag-cancelled" : "column-order-native");
      return {
        nativeInput: true,
        cancelled: !!data.cancelled,
        order: order(),
        preferencesSaved: true,
        taskStatesPreserved: true,
        previewCleared: true,
      };
    },
    async automationCollapsedColumns() {
      await saveTaskAutomation({
        ...(await call<TaskAutomationSettings>("task_automation_settings")),
        enabled: false,
      });
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      useTheme.getState().set({ mode: "light" });
      await qa.click("显示设置");
      for (const input of document.querySelectorAll<HTMLInputElement>(
        '.inbox-display-popover input[type="checkbox"]',
      )) {
        if (input.closest("label")?.textContent?.includes("紧凑")) continue;
        if (!input.checked) input.click();
      }
      await qa.click("显示设置");
      await qa.until(
        () => document.querySelectorAll("[data-board-column]").length === 5,
        "five expanded stages",
      );
      await completed("折叠验收 · 已完成甲");
      await completed("折叠验收 · 已完成乙");
      await qa.record("start", "collapsed-columns");
      try {
        await fold("已完成");
        await qa.until(
          () => !column("done") && count("done") === 2,
          "completed tasks folded into their summary",
        );
        check(
          document.activeElement?.getAttribute("aria-label") === "查看已完成列任务",
          "Collapse must preserve keyboard focus",
        );
        await qa.capture("completed-column-collapsed-light");
        await qa.click("查看已完成列任务");
        await qa.until(
          () => popover()?.querySelectorAll('[role="listitem"]').length === 2,
          "popover shows folded tasks",
        );
        check(!column("done"), "Preview must not expand the stage");
        await qa.capture("collapsed-preview-light");

        await completed("折叠验收 · 已完成丙");
        await qa.until(
          () => count("done") === 3,
          "collapsed count updates from real storage changes",
        );
        check(!column("done"), "A new completed task must keep the column folded");
        await qa.until(
          () => popover()?.querySelectorAll('[role="listitem"]').length === 3,
          "open preview updates with the live task count",
        );
        escape();
        await qa.until(() => !popover(), "Escape closes preview");
        await qa.until(
          () => document.activeElement?.getAttribute("aria-label") === "查看已完成列任务",
          "Preview restores trigger focus after closing",
        );
        await qa.click("查看已完成列任务");
        await qa.click("查看任务：折叠验收 · 已完成甲", popover()!);
        await qa.until(
          () => document.querySelector('[aria-label="任务详情"]'),
          "task detail from popover",
        );
        check(
          !popover() && !column("done"),
          "Opening a task must close its preview and keep the stage folded",
        );
        await qa.click("关闭任务详情");
        await qa.click("任务筛选");
        await qa.fill("搜索任务", "已完成丙");
        await qa.click("任务筛选");
        await qa.until(() => count("done") === 1, "collapsed count follows the active task filter");
        await qa.click("任务筛选");
        await qa.fill("搜索任务", "");
        await qa.click("任务筛选");
        await qa.until(() => count("done") === 3, "clearing search restores the count");

        await qa.click("待审核列操作");
        await qa.click("折叠此列");
        await qa.until(
          () => !column("review") && count("review") === 0,
          "empty columns can also fold",
        );
        await qa.click("查看待审核列任务");
        await qa.until(
          () => popover()?.textContent?.includes("暂无待审核交付"),
          "empty folded preview",
        );
        check(!column("review"), "Empty preview must stay folded");
        escape();
        await qa.until(() => !popover(), "close empty preview");
        await qa.click("收起已折叠列");
        check(
          collapsed("done")?.getClientRects().length === 0,
          "The collapsed group must also close",
        );
        await qa.click("展开已折叠列");
        await qa.click("已完成折叠列操作");
        await qa.click("展开此列");
        await qa.until(
          () => column("done")?.querySelectorAll("[data-task-id]").length === 3,
          "menu restores completed tasks",
        );
        check(
          document.activeElement?.getAttribute("aria-label") === "拖动已完成列调整顺序",
          "Expand must restore focus to the column header",
        );
        await fold("已完成");

        await qa.click("显示设置");
        const doneToggle = [
          ...document.querySelectorAll<HTMLLabelElement>(".inbox-display-popover label"),
        ]
          .find((label) => label.textContent?.trim() === "已完成")
          ?.querySelector<HTMLInputElement>("input");
        check(doneToggle && !doneToggle.checked, "Display settings must reflect the folded column");
        doneToggle.click();
        await qa.until(
          () => !!column("done") && !collapsed("done"),
          "display settings can expand a folded column",
        );
        doneToggle.click();
        await qa.until(() => !!collapsed("done"), "display settings can fold a column");
        await qa.click("显示设置");

        await fold("待澄清");
        await fold("执行中");
        check(
          column("ready")?.querySelector<HTMLButtonElement>(".inbox-column-handle")?.disabled,
          "The last expanded stage must remain available",
        );
        await qa.click("查看待澄清列任务");
        await qa.click("展开待澄清列");
        await qa.click("查看执行中列任务");
        await qa.click("展开执行中列");
        await qa.until(
          () => document.querySelectorAll("[data-board-column]").length === 3,
          "three expanded and two folded stages",
        );
        const tasks = await qa.all();
        check(
          tasks.length === 3 && tasks.every((task) => taskInboxStage(task) === "done"),
          "Folding must preserve all original tasks and stages",
        );
        const prefs = JSON.parse(localStorage.getItem("lumo.task-board.preferences.v1") || "{}");
        check(
          prefs.hidden.includes("done") &&
            prefs.hidden.includes("review") &&
            prefs.hidden.length === 2,
          "Both folded stages must be saved as preferences",
        );
        await qa.capture("collapsed-columns-light");
        useTheme.getState().set({ mode: "dark" });
        await qa.capture("collapsed-columns-dark");
        await getCurrentWindow().setSize(new LogicalSize(1050, 700));
        const scrollingTasks: TaskInboxItem[] = [];
        for (let index = 0; index < 10; index++)
          scrollingTasks.push(
            await taskInbox.create(
              {
                ...inboxDraft(),
                title: `滚动验收 ${index}`,
                instruction: "仅验证滚动布局",
                workspaceId: "project-a",
                agentId: "codex",
              },
              "ready",
            ),
          );
        await qa.until(
          () => column("ready")?.querySelectorAll("[data-task-id]").length === 10,
          "real tasks fill the scrolling column",
        );
        const rail = document.querySelector<HTMLElement>(".inbox-collapsed-columns")!;
        const bounds = rail.getBoundingClientRect();
        const scroller = document.querySelector<HTMLElement>(".inbox-board-scroll")!;
        scroller.scrollLeft = scroller.scrollWidth;
        scroller.scrollTop = 30;
        await new Promise((done) => requestAnimationFrame(done));
        const after = rail.getBoundingClientRect();
        check(
          scroller.scrollLeft > 0 && scroller.scrollTop > 0,
          "Both scroll directions must actually move",
        );
        check(
          Math.abs(bounds.left - after.left) < 1 &&
            Math.abs(bounds.top - after.top) < 1 &&
            after.right <= innerWidth,
          "Folded rail must stay fixed during horizontal and vertical scrolling",
        );
        await qa.click("查看已完成列任务");
        await qa.until(() => popover(), "narrow preview");
        const previewBounds = popover()!.getBoundingClientRect();
        check(
          previewBounds.left >= 0 &&
            previewBounds.right <= innerWidth &&
            previewBounds.bottom <= innerHeight,
          "Preview must stay inside the viewport",
        );
        await qa.capture("collapsed-preview-dark-narrow");
        escape();
        await qa.capture("collapsed-columns-narrow");
        await taskInbox.remove(scrollingTasks);
        await qa.until(
          () => column("ready")?.querySelectorAll("[data-task-id]").length === 0,
          "scroll fixtures removed without changing completed tasks",
        );
        check(
          document.documentElement.scrollWidth <= innerWidth,
          "Task board must not overflow the window",
        );
        check(qa.errors.length === 0, qa.errors.join("; "));
        return {
          menuOnlyCollapse: true,
          menuCollapse: true,
          previewWithoutExpansion: true,
          livePreview: true,
          previewTaskDetails: true,
          previewEscapeAndFocus: true,
          emptyPreview: true,
          fixedRail: true,
          menuExpand: true,
          liveCounts: true,
          filteredCounts: true,
          emptyColumn: true,
          groupToggle: true,
          displaySettingsSynchronized: true,
          lastColumnKept: true,
          focusPreserved: true,
          tasksPreserved: true,
          preferencesSaved: true,
          themesAndNarrowLayout: true,
        };
      } finally {
        await qa.record("stop", "collapsed-columns");
      }
    },
    async automationCollapsedColumnsReload() {
      await qa.until(
        () => !!collapsed("done") && !!collapsed("review"),
        "folded columns after native restart",
      );
      check(!column("done") && !column("review"), "Saved columns must stay folded after restart");
      check(
        order().join() === "running,clarify,ready",
        "Column order was not restored after native restart",
      );
      check(
        count("done") === 3 && count("review") === 0,
        "Restart must restore current counts including zero",
      );
      await qa.click("查看已完成列任务");
      await qa.until(
        () => popover()?.querySelectorAll('[role="listitem"]').length === 3,
        "folded preview after restart",
      );
      const preview = popover()!;
      const task = preview.querySelector<HTMLElement>(".inbox-collapsed-task")!;
      const expand = preview.querySelector<HTMLElement>(".inbox-collapsed-expand")!;
      const previewAppearance = {
        width: preview.getBoundingClientRect().width,
        taskHeight: task.getBoundingClientRect().height,
        taskBorder: getComputedStyle(task).borderWidth,
        expandHeight: expand.getBoundingClientRect().height,
        expandClass: expand.className,
        expandFocusShadow: getComputedStyle(expand).boxShadow,
        triggerFocusShadow: getComputedStyle(
          collapsed("done")!.querySelector<HTMLElement>("[data-collapsed-open]")!,
        ).boxShadow,
      };
      await qa.capture("collapsed-preview-after-restart");
      await qa.click("展开已完成列");
      await qa.until(
        () => column("done")?.querySelectorAll("[data-task-id]").length === 3,
        "all completed tasks after restart",
      );
      await fold("已完成");
      await getCurrentWindow().setSize(new LogicalSize(1440, 940));
      useTheme.getState().set({ mode: "light" });
      await qa.capture("collapsed-columns-after-restart");
      return {
        nativeRestart: true,
        preferencesRestored: true,
        countsRestored: true,
        completedTasksRestored: true,
        previewAppearance,
      };
    },
  };
}
