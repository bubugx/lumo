import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { taskInbox, inboxDraft, refreshTaskInbox } from "../../apps/desktop/src/lib/task-inbox";
import { useHub } from "../../apps/desktop/src/lib/store";
import { useTheme } from "../../apps/desktop/src/lib/theme";
import { call } from "../../apps/desktop/src/lib/bridge";
import { taskInboxStage, taskInboxWorkspaceIds } from "../../packages/protocol/task-inbox";

export function taskFileActionsChecks({ click, fill, capture, all, until, errors }: any) {
  const check = (value: unknown, message: string) => {
    if (!value) throw Error(message);
  };
  let selectedId = "";
  let priorSession = "";
  let priorSessions = 0;
  const close = async () => {
    if (document.querySelector('[aria-label="关闭任务详情"]')) await click("关闭任务详情");
  };
  return {
    fileActionsPicker: async () => {
      await close();
      priorSession = useHub.getState().activeSession;
      priorSessions = useHub.getState().sessions.length;
      await click("在待澄清新建任务");
      await fill("任务名称", "跨项目：完善桌面与服务端的连接反馈");
      await fill("任务说明", "在桌面与服务端项目中一起完善连接反馈，保留原有文件并验证修改。");
      check(
        !document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")?.open,
        "Advanced workspace settings are expanded",
      );
      await click("执行项目");
      const projects = document.querySelector(".inbox-project-picker")!;
      const registered = [
        ...projects.querySelectorAll<HTMLLabelElement>(".inbox-project-option"),
      ].find((node) => node.textContent?.includes("验收项目甲"));
      check(registered, "Registered Lumo projects are missing from the default picker");
      registered!.querySelector<HTMLInputElement>("input")!.click();
      await capture("00-registered-projects-and-folder-entry");
      await click("完成", projects);
      const advanced = document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")!;
      advanced.open = true;
      await fill("运行工作目录", "/unused-previous-task-directory");
      await click("执行位置");
      const worktree = await until(
        () =>
          [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
            node.textContent?.includes("创建独立 worktree"),
          ),
        "worktree option",
      );
      worktree.click();
      advanced.open = false;
      await click("执行项目");
      check(
        !document.querySelector('.inbox-project-input [aria-label="从系统文件夹选择执行项目"]'),
        "Folder selection still occupies the form row",
      );
      check(
        document.querySelector('.inbox-project-picker [aria-label="从系统文件夹选择执行项目"]'),
        "Other-folder entry is missing from the project picker",
      );
      await click("从系统文件夹选择执行项目");
      return { priorSession, priorSessions };
    },
    fileActionsPickerCancelled: async () => {
      await until(
        () => !document.querySelector<HTMLButtonElement>('[aria-label="执行项目"]')?.disabled,
        "native folder picker cancellation",
      );
      check(
        document
          .querySelector<HTMLButtonElement>('[aria-label="执行项目"]')
          ?.textContent?.includes("验收项目甲"),
        "Cancelling folder selection changed the project",
      );
      check(
        document.querySelector<HTMLInputElement>('[aria-label="运行工作目录"]')?.value ===
          "/unused-previous-task-directory",
        "Cancelling folder selection cleared existing execution settings",
      );
      await click("执行项目");
      await click("从系统文件夹选择执行项目");
      return { cancellationPreservedProjectAndSettings: true };
    },
    fileActionsPickerDone: async ({ path }: any) => {
      const selected = await until(
        () => useHub.getState().workspaces.find((work) => work.path === path),
        "picked external project registration",
      );
      selectedId = selected.id;
      check(
        useHub.getState().activeSession === priorSession &&
          useHub.getState().sessions.length === priorSessions,
        "Task project picker changed the active conversation",
      );
      await click("执行项目");
      const option = await until(
        () =>
          [...document.querySelectorAll<HTMLLabelElement>(".inbox-project-option")].find((node) =>
            node.textContent?.includes("验收项目甲"),
          ),
        "project multiselect",
      );
      const checkbox = option.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      if (!checkbox.checked) checkbox.click();
      await click("完成", document.querySelector(".inbox-project-picker"));
      await capture("01-projects-advanced-collapsed");
      document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")!.open = true;
      await capture("02-projects-advanced-expanded");
      document.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")!.open = false;
      await click("创建任务", document.querySelector(".task-inbox-create-modal"));
      const saved = await until(
        async () =>
          (await all()).find((entry: any) => entry.title === "跨项目：完善桌面与服务端的连接反馈"),
        "multi-project task saved",
      );
      check(
        taskInboxWorkspaceIds(saved).includes(selectedId) &&
          taskInboxWorkspaceIds(saved).includes("project-a"),
        "Saved task lost selected projects",
      );
      check(
        !saved.workspacePath && !saved.workspaceMode,
        "Default project execution acquired an explicit workspace override",
      );
      check(
        saved.workspaceId === selectedId,
        "The chosen folder did not become the primary project",
      );
      check(
        !document.querySelector(".inbox-workspace-details"),
        "Execution-site block is still in task information",
      );
      check(
        !document.body.textContent?.includes("开始执行会保存当前内容并启动 Agent"),
        "Redundant execution hint remains",
      );
      await capture("03-task-information-clean");
      await close();
      const started = await taskInbox.move(saved, "running");
      const reviewed = await until(async () => {
        const entry = await taskInbox.get(started.id);
        return taskInboxStage(entry) === "review" ? entry : undefined;
      }, "multi-project native turn completed");
      const snapshot = await call<any>("load_state");
      const session = snapshot.sessions.find((session: any) => session.id === reviewed.sessionId);
      check(
        session.directory === path,
        "Default execution did not use the selected project directory",
      );
      check(session.projectDirectories.length === 2, "Native session lost additional projects");
      return {
        id: reviewed.id,
        sessionId: session.id,
        workspaceIds: taskInboxWorkspaceIds(reviewed),
        directories: session.projectDirectories,
        workspace: reviewed.management.workspace,
        selectedId,
        activeConversationPreserved: true,
      };
    },
    fileActionsLayout: async ({ theme, width }: any) => {
      await close();
      useTheme.getState().set({ mode: theme });
      await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 720 : 940));
      await until(
        () => innerWidth === width && document.documentElement.dataset.theme === theme,
        "layout ready",
      );
      await click("在待澄清新建任务");
      await click("执行项目");
      const nodes = [...document.querySelectorAll<HTMLLabelElement>(".inbox-project-option")];
      for (const node of nodes.filter(
        (node) =>
          node.textContent?.includes("验收项目甲") || node.textContent?.includes("验收项目乙"),
      ))
        node.querySelector<HTMLInputElement>("input")!.click();
      await capture(`projects-picker-${theme}-${width}`);
      await click("完成", document.querySelector(".inbox-project-picker"));
      const form = document.querySelector(".task-inbox-create-modal")!;
      const project = form
        .querySelector<HTMLElement>(".inbox-project-input")!
        .getBoundingClientRect();
      const executor = form
        .querySelector<HTMLElement>('[aria-label="执行器"]')!
        .getBoundingClientRect();
      check(Math.abs(project.top - executor.top) < 2, "Project and executor fields are misaligned");
      check(form.scrollWidth <= form.clientWidth + 1, "Task form overflows horizontally");
      check(
        !form.querySelector<HTMLDetailsElement>(".inbox-workspace-settings")!.open,
        "Advanced settings were not collapsed on new form",
      );
      await capture(`projects-form-${theme}-${width}`);
      await click("取消", form);
      return { theme, width, aligned: true, noOverflow: true, advancedCollapsed: true };
    },
    fileActionsPrepareDrag: async ({
      scenario,
      theme = "light",
      width = 1440,
      reduce = false,
    }: any) => {
      await close();
      useTheme.getState().set({ mode: theme });
      document.documentElement.dataset.motion = reduce ? "reduce" : "system";
      await getCurrentWindow().setSize(new LogicalSize(width, width === 1050 ? 720 : 940));
      await until(() => innerWidth === width, "native drag viewport");
      let entry = await taskInbox.create(
        {
          ...inboxDraft(),
          title: `拖动删除验收 · ${scenario}`,
          instruction: scenario === "running" ? "BOARD_HOLD" : "BOARD_QUICK",
          workspaceId: "",
          workspaceIds: [],
        },
        "clarify",
      );
      if (scenario === "running") {
        entry = await taskInbox.move(entry, "running");
        await until(
          async () => (await taskInbox.get(entry.id)).executionStatus === "running",
          "running deletion fixture",
        );
      }
      await refreshTaskInbox();
      const source = await until(
        () => document.querySelector<HTMLElement>(`[data-task-id="${entry.id}"]`),
        "draggable task",
      );
      source.scrollIntoView({ block: "nearest", inline: "nearest" });
      await getCurrentWindow().setFocus();
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
      await until(
        () => !source.getAnimations().some((animation) => animation.playState === "running"),
        "task card position settled",
      );
      if (scenario === "running") await capture("running-task-before-drag");
      const rect = source.getBoundingClientRect();
      const content = document.querySelector(".inbox-workbench-content")!.getBoundingClientRect();
      const target = document.querySelector('[data-board-column="ready"]')!.getBoundingClientRect();
      const scale = await getCurrentWindow().scaleFactor();
      const origin = await getCurrentWindow().innerPosition();
      const outer = await getCurrentWindow().outerSize();
      const x = origin.x / scale,
        y = origin.y / scale + outer.height / scale - innerHeight;
      const end =
        scenario === "column"
          ? [target.left + 90, target.top + 160]
          : scenario === "outside"
            ? [content.left + 90, content.top - 20]
            : [content.left + content.width / 2, content.bottom - 52];
      check(!document.querySelector("[data-board-delete]"), "Recycle region exists while idle");
      return {
        id: entry.id,
        scenario,
        revision: entry.revision,
        coordinates: [x + rect.left + 42, y + rect.top + 25, x + end[0], y + end[1]],
        contentWidth: content.width,
      };
    },
    fileActionsInspectDrag: async ({ scenario, contentWidth }: any) => {
      const recycle = await until(
        () => document.querySelector<HTMLElement>("[data-board-delete]"),
        "recycle region during native drag",
      );
      const active = !["column", "outside"].includes(scenario);
      await until(
        () => recycle.classList.contains("is-active") === active,
        "recycle hover feedback",
      );
      await until(
        () => !recycle.getAnimations().some((animation) => animation.playState === "running"),
        "recycle entry transition completed",
      );
      const bounds = recycle.getBoundingClientRect();
      const content = document.querySelector(".inbox-workbench-content")!.getBoundingClientRect();
      const footer = document.querySelector(".inbox-sidebar-bottom")!.getBoundingClientRect();
      check(
        Math.abs(bounds.left - content.left) < 1 && Math.abs(bounds.right - content.right) < 1,
        "Recycle region must span the task panel",
      );
      check(
        Math.abs(bounds.height - footer.height) < 1 && Math.abs(bounds.top - footer.top) < 1,
        "Recycle region must align with the sidebar footer",
      );
      check(
        document.querySelector(".inbox-workbench-content")!.getBoundingClientRect().width ===
          contentWidth,
        "Drag recycle region changed layout",
      );
      if (active)
        check(
          !document.querySelector(".inbox-column.drop-active"),
          "Recycle overlaps column destination",
        );
      const reduced = document.documentElement.dataset.motion === "reduce";
      if (reduced)
        check(getComputedStyle(recycle).animationName === "none", "Recycle ignores reduced motion");
      await capture(`recycle-${scenario}`);
      return { shownOnlyWhileDragging: true, active, reduced, layoutStable: true };
    },
    fileActionsFinishDrag: async ({ id, scenario }: any) => {
      await until(
        () =>
          !document.querySelector("[data-board-delete]") &&
          !document.querySelector(".inbox-task-drag-preview"),
        "drag region and preview removed",
      );
      if (["delete", "drop-cancel", "running"].includes(scenario)) {
        await until(
          () => document.querySelector(".lumo-confirm[open]"),
          "existing deletion confirmation",
        );
        await capture(`recycle-confirm-${scenario}`);
        const confirmation = document.querySelector(".lumo-confirm[open]")!;
        await click(scenario === "drop-cancel" ? "取消" : "永久删除", confirmation);
      }
      if (["delete", "running"].includes(scenario))
        await until(
          async () => !(await all()).some((item: any) => item.id === id),
          "task deleted by native host",
        );
      else {
        const saved = await taskInbox.get(id);
        check(
          taskInboxStage(saved) === (scenario === "column" ? "ready" : "clarify"),
          "Cancelled or unrelated drop changed task state",
        );
      }
      check(!errors.length, "UI errors: " + errors.join("\n"));
      return {
        id,
        scenario,
        deleted: ["delete", "running"].includes(scenario),
        cleanupComplete: true,
        errors,
      };
    },
  };
}
