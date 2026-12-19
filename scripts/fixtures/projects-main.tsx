// Production UI, store, host queue and filesystem; only the model is a protocol peer.
import { createRoot } from "react-dom/client";
import { App } from "../../apps/desktop/src/App";
import { useHub } from "../../apps/desktop/src/lib/store";
import { initial } from "../../apps/desktop/src/lib/hub-defaults";
import { call } from "../../apps/desktop/src/lib/bridge";
import { saveProject } from "../../apps/desktop/src/lib/project-persistence";
import { openProjectEditor } from "../../apps/desktop/src/lib/project-editor";
import { projectRoots } from "../../apps/desktop/src/lib/projects";
import { taskInbox } from "../../apps/desktop/src/lib/task-inbox";
import { useToolDock } from "../../apps/desktop/src/lib/tool-dock";
import { initializeTheme, useTheme } from "../../apps/desktop/src/lib/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../apps/desktop/src/onboarding.less";
import "../../apps/desktop/src/quick-starts.less";
import "../../apps/desktop/src/motion.less";
import "../../packages/ui/style.less";

declare const __PROJECTS_QA__: {
  endpoint: string;
  web: string;
  api: string;
  extra: string[];
  agent: (typeof initial.agents)[number];
};
const qa = __PROJECTS_QA__;
const state = () => useHub.getState();
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));
const check = (value: unknown, message: string) => {
  if (!value) throw Error(message);
};
const checks: string[] = [];
const pass = (name: string) => checks.push(name);
const post = async (path: string, data: unknown = {}) => {
  const response = await fetch(qa.endpoint + path, { method: "POST", body: JSON.stringify(data) });
  if (!response.ok) throw Error(path + ": " + (await response.text()));
  return response.json();
};
const until = async <T,>(read: () => T | Promise<T>, label: string): Promise<NonNullable<T>> => {
  const start = Date.now();
  while (Date.now() - start < 45000) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await delay(80);
  }
  throw Error("等待超时：" + label + "\n" + document.body.innerText.slice(-3000));
};
const button = async (label: string) =>
  until(
    () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) =>
          node.offsetWidth &&
          (node.getAttribute("aria-label") === label || node.textContent?.trim() === label),
      ),
    label,
  );
const click = async (label: string) => {
  (await button(label)).click();
  await delay(100);
};
const fill = async (name: string) => {
  const input = await until(
    () => document.querySelector<HTMLInputElement>('[aria-label="项目名称"]'),
    "项目名称",
  );
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await delay(80);
};
const capture = async (name: string) => {
  await post("/activate");
  await delay(250);
  await post("/capture", { name, html: document.documentElement.outerHTML });
};
const drop = async (paths: string[]) => {
  const area = await until(
    () => document.querySelector<HTMLElement>(".project-editor-drop"),
    "目录拖入区域",
  );
  await getCurrentWindow().setFocus();
  const rect = area.getBoundingClientRect();
  const scale = await getCurrentWindow().scaleFactor();
  const origin = await getCurrentWindow().innerPosition();
  const outer = await getCurrentWindow().outerSize();
  await post("/drop", {
    paths,
    x: origin.x / scale + rect.left + rect.width / 2,
    y: origin.y / scale + outer.height / scale - innerHeight + rect.top + rect.height / 2,
  });
  await until(() => area.getAttribute("aria-busy") === "false", "目录导入完成");
  await delay(150);
};
const errors: string[] = [];
window.addEventListener("error", (event) => errors.push(event.message));
window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

async function main() {
  localStorage.setItem("lumo.telemetry", "false");
  initializeTheme();
  await call("save_state", {
    snapshot: {
      ...initial,
      agents: [qa.agent],
      sessions: [],
      workspaces: [],
      petEnabled: false,
      activityFloatEnabled: false,
    },
  });
  await state().init();
  useHub.setState({ init: async () => {}, ready: true });
  createRoot(document.getElementById("root")!).render(<App initialOnboarding={false} />);
  await delay(500);
  const cancelled = state().addWorkspace();
  check((await button("创建项目")).disabled, "空名称与空目录仍允许创建");
  await capture("00-create-empty-disabled");
  await fill("取消创建");
  await click("取消");
  check(!(await cancelled) && !state().workspaces.length, "取消产生了空项目");
  pass("取消创建不留项目");

  const creating = state().addWorkspace();
  await fill("产品研究");
  await capture("01-create-virtual-project");
  await click("创建项目");
  const virtual = await creating;
  check(
    virtual && !projectRoots(virtual).length && virtual.path === virtual.homePath,
    "零目录项目未使用托管目录",
  );
  pass("表单创建零目录项目与稳定数据目录");

  const fromPicker = state().addWorkspace();
  await until(() => document.querySelector(".project-editor"), "目录导入表单");
  await post("/record/start");
  await click("添加目录");
  await delay(500);
  await post("/pick", { path: qa.web });
  await until(
    () => document.querySelectorAll(".project-editor-roots li").length === 1,
    "系统选择器导入目录",
  );
  check(
    !document.querySelector<HTMLInputElement>('[aria-label="项目名称"]')!.value,
    "目录选择覆盖了名称输入",
  );
  check(!(await button("创建项目")).disabled, "只选择目录时无法创建");
  await capture("07-directory-name-fallback");
  await click("创建项目");
  const picked = await fromPicker;
  check(picked?.name === "web" && picked.roots?.[0].path === qa.web, "未按实际目录名创建项目");
  pass("真实系统目录选择器、空名称创建与目录名回退");

  const fromDrop = state().addWorkspace();
  await fill("拖入资料");
  await drop([qa.web + "/seed.txt", qa.api]);
  check(
    !document.querySelector(".conversation .composer-attachments"),
    "项目导入同时把文件添加到了背景会话",
  );
  check(
    document.querySelectorAll(".project-editor-roots li").length === 2,
    "原生文件与目录拖入没有导入两个目录",
  );
  await drop([qa.web + "/seed.txt", qa.api]);
  check(
    document.querySelectorAll(".project-editor-roots li").length === 2,
    "重复拖入产生了重复目录",
  );
  await drop(qa.extra);
  await until(
    () => document.querySelector('[role="alert"]')?.textContent?.includes("最多关联 10 个目录"),
    "超限错误提示",
  );
  check(
    document.querySelectorAll(".project-editor-roots li").length === 2,
    "超限拖入破坏了已有目录",
  );
  check(
    document.querySelector<HTMLInputElement>('[aria-label="项目名称"]')!.value === "拖入资料",
    "导入失败丢失了自定义名称",
  );
  await capture("08-drop-files-and-directories");
  await click("创建项目");
  const dropped = await fromDrop;
  check(
    dropped?.name === "拖入资料" &&
      dropped.roots?.[0].filePath === qa.web + "/seed.txt" &&
      dropped.roots?.[1].path === qa.api,
    "拖入未保留文件入口、所属目录或自定义名称",
  );
  pass("真实 AppKit 文件和文件夹拖入、重复去重、超限恢复、自定义名称保留与背景会话隔离");
  await post("/record/stop");

  const chat = state().newSession("single", virtual!.id)!;
  await state().save();
  await state().send("PROJECTS_QA：在虚拟项目中输出一份验收报告。");
  await until(
    () =>
      state()
        .sessions.find((entry) => entry.id === chat.id)
        ?.messages.some(
          (message) => message.role === "assistant" && message.status === "completed",
        ),
    "虚拟项目真实执行",
  );
  check(
    state()
      .sessions.find((entry) => entry.id === chat.id)
      ?.messages.some((message) =>
        message.blocks.some((block) => block.text.includes("PROJECTS_NATIVE_OK")),
      ),
    "虚拟执行没有收到输出",
  );
  pass("虚拟项目通过真实宿主执行并交付成果");

  const roots = [
    { id: "web", name: "Web", path: qa.web },
    { id: "api", name: "API", path: qa.api },
  ];
  const mounted = await saveProject({
    id: virtual!.id,
    expectedRevision: virtual!.revision,
    name: "商城",
    roots,
  });
  check(
    mounted.id === virtual!.id && mounted.homePath === virtual!.homePath,
    "挂载改变项目身份或数据目录",
  );
  pass("同一项目挂载两个真实目录并保留会话");
  const editing = openProjectEditor(mounted.id);
  await until(() => document.querySelector(".project-editor-roots"), "编辑目录列表");
  check(
    !document.querySelector(".project-editor")!.textContent?.includes("默认目录"),
    "编辑表单仍在区分默认目录",
  );
  for (const path of document.querySelectorAll<HTMLElement>(".project-editor-path")) {
    const style = getComputedStyle(path);
    check(
      style.whiteSpace === "nowrap" &&
        style.textOverflow === "ellipsis" &&
        path.title === path.textContent,
      "关联目录路径没有单行省略或完整提示",
    );
    check(path.scrollWidth > path.clientWidth, "验收路径长度不足，无法验证截断");
  }
  await fill("商城协作");
  await capture("02-edit-two-directories-light");
  useTheme.getState().set({ mode: "dark" });
  await delay(250);
  await capture("03-edit-two-directories-dark");
  await getCurrentWindow().setSize(new LogicalSize(1050, 760));
  await delay(250);
  await capture("04-edit-two-directories-narrow");
  check(
    document.querySelector(".project-editor")!.getBoundingClientRect().right <= innerWidth,
    "编辑窗口超出视口",
  );
  useTheme.getState().set({ mode: "light" });
  await click("保存修改");
  const renamed = await editing;
  check(
    renamed?.name === "商城协作" && renamed.roots?.length === 2 && renamed.id === chat.workspaceId,
    "编辑名称或关联目录未保存",
  );
  pass("真实表单改名、平等目录、单行路径、亮暗主题与窄窗口");
  await state().send("PROJECTS_QA：检查当前项目的两个目录并更新验收文件。");
  await until(
    () =>
      state()
        .sessions.find((entry) => entry.id === chat.id)
        ?.messages.filter(
          (message) => message.role === "assistant" && message.status === "completed",
        ).length === 2,
    "多目录执行",
  );
  const refreshed = state().sessions.find((entry) => entry.id === chat.id)!;
  check(
    refreshed.directory === qa.web && refreshed.projectDirectories?.length === 2,
    "旧会话未采用新项目范围",
  );
  pass("普通会话下轮执行采用全部工作目录");
  await call("write_workspace_file", {
    sessionId: chat.id,
    cwd: qa.web,
    path: "viewer-edit.md",
    content: "WEB_VIEWER_EDIT",
  });
  check(
    (await call("read_workspace_file", { cwd: qa.web, path: "viewer-edit.md" })) ===
      "WEB_VIEWER_EDIT",
    "第二目录的文件保存失败",
  );
  pass("文件查看器保存按当前目录解析并允许完整挂载范围");
  const dock = useToolDock.getState();
  dock.activateContext(chat.id);
  const apiViewer = dock.open("files", { cwd: qa.api, sessionId: chat.id, title: "API" });
  state().update({ tool: "files" });
  const directoryPicker = await button("查看项目目录");
  directoryPicker.focus();
  directoryPicker.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
  );
  const webOption = await until(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent?.trim() === "Web",
      ),
    "Web 目录选项",
  );
  webOption.focus();
  webOption.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await until(
    () =>
      useToolDock.getState().tabs.find((entry) => entry.id === useToolDock.getState().activeId)
        ?.cwd === qa.web,
    "切换文件查看目录",
  );
  check(
    useToolDock.getState().tabs.some((entry) => entry.id === apiViewer.id && entry.cwd === qa.api),
    "目录切换丢失原查看器",
  );
  await capture("06-switch-project-files");
  state().update({ tool: null });
  pass("实际文件查看器可切换目录并保留原查看页签");

  const draft = {
    title: "跨目录任务",
    instruction: "PROJECTS_QA_SLOW：检查项目两个目录并交付报告。",
    workspaceId: renamed!.id,
    workspaceIds: [renamed!.id],
    note: "",
    agentId: qa.agent.id,
    profileId: "",
    permissionMode: "auto" as const,
    parameters: {},
  };
  const item = await taskInbox.submit(draft);
  const started = await taskInbox.start(item, draft);
  await until(
    async () => (await taskInbox.get(started.id)).executionStatus === "running",
    "任务真实运行",
  );
  const remove = openProjectEditor(renamed!.id);
  await click("移除关联目录：Web");
  await click("移除关联目录：API");
  await capture("05-remove-mounts-keep-history");
  await click("保存修改");
  const unmounted = await remove;
  check(
    unmounted?.homePath === virtual!.homePath && !projectRoots(unmounted).length,
    "移除目录改变存储位置",
  );
  check(
    (await taskInbox.get(started.id)).executionStatus === "running",
    "移除目录前任务已经结束，无法证明运行中编辑",
  );
  const review = await until(async () => {
    const current = await taskInbox.get(started.id);
    return current.stage === "review" && current;
  }, "任务交付");
  const taskState = await call<any>("load_state");
  const pinned = taskState.sessions.find((entry: any) => entry.id === started.sessionId);
  check(
    pinned.projectDirectories.length === 2 && pinned.directory === qa.web,
    "项目编辑改写了已有任务范围",
  );
  pass("运行期间移除全部挂载不改变任务现场");
  const reworked = await taskInbox.review(review, "changes", "PROJECTS_QA：按原任务目录再次验证。");
  const reviewed = await until(async () => {
    const current = await taskInbox.get(reworked.id);
    return current.stage === "review" && current;
  }, "任务返工");
  await taskInbox.review(reviewed, "approve");
  pass("目录移除后任务仍在原范围返工并可验收");
  const virtualDraft = {
    ...draft,
    title: "虚拟项目任务",
    instruction: "PROJECTS_QA：在项目文件中交付研究记录。",
  };
  const virtualItem = await taskInbox.submit(virtualDraft);
  const virtualStarted = await taskInbox.start(virtualItem, virtualDraft);
  const virtualReview = await until(async () => {
    const current = await taskInbox.get(virtualStarted.id);
    return current.stage === "review" && current;
  }, "虚拟项目任务交付");
  check(
    virtualStarted.management?.workspace?.path === virtual!.homePath,
    "虚拟项目任务没有使用托管目录",
  );
  await taskInbox.review(virtualReview, "approve");
  pass("移除所有目录后新任务在同一托管项目中正常执行");

  const pending = openProjectEditor(unmounted!.id);
  await fill("不应保存的名称");
  await click("取消");
  await pending;
  check(
    state().workspaces.find((entry) => entry.id === virtual!.id)?.name === "商城协作",
    "取消编辑未保留原名称",
  );
  pass("取消编辑丢弃未保存修改");
  await state().save();
  const saved = await call<any>("load_state");
  check(
    saved.workspaces[0].name === "商城协作" &&
      saved.workspaces[0].roots.length === 0 &&
      saved.sessions.some((entry: any) => entry.id === chat.id),
    "重新读取丢失项目或会话",
  );
  pass("持久化重新读取保留项目身份、名称与会话");
  check(!errors.length, "窗口脚本错误：" + errors.join("\n"));
  await post("/result", {
    passed: true,
    checks,
    errors,
    projectId: virtual!.id,
    homePath: virtual!.homePath,
    sessionId: chat.id,
    taskId: started.id,
    taskSessionId: started.sessionId,
  });
}
void main().catch((error) =>
  post("/result", {
    passed: false,
    checks,
    error: String(error),
    stack: error.stack,
    errors,
    body: document.body.innerText.slice(-4000),
  }),
);
