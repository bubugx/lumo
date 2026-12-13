// Real macOS WebKit plugin surface, native IPC, Git repositories and Agent MCP.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

const repo = resolve(import.meta.dirname, "..");
const output = join(repo, "work/git-workspace-native");
const temp = await realpath(await mkdtemp(join(tmpdir(), "lumo-git-qa-")));
const project = join(temp, "River Search");
const remote = join(temp, "river.git");
const manual = join(temp, "River Mirror");
const packaged = join(temp, "plugin");
await Promise.all([output, project, packaged].map((path) => mkdir(path, { recursive: true })));
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, "-c", "commit.gpgSign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
git(project, "init", "-b", "main");
git(project, "config", "user.name", "River Search Team");
git(project, "config", "user.email", "qa@example.test");
await mkdir(join(project, "src"));
await writeFile(join(project, "README.md"), "# River Search\n\nLocal text indexing service.\n");
await writeFile(join(project, "src/index.js"), "export const version = 1;\n");
git(project, "add", ".");
git(project, "commit", "-m", "Initialize the search index service");
git(project, "switch", "-c", "feature/batch-index");
await writeFile(
  join(project, "src/index.js"),
  "export const version = 2;\nexport const batchSize = 100;\n",
);
git(project, "commit", "-am", "Batch documents before updating the index");
git(project, "switch", "main");
await writeFile(
  join(project, "README.md"),
  "# River Search\n\nLocal text indexing service.\n\nRun Node.js 22 or later.\n",
);
git(project, "commit", "-am", "Document the local runtime");
git(project, "merge", "--no-ff", "feature/batch-index", "-m", "Merge batch indexing");
git(temp, "init", "--bare", "-b", "main", remote);
git(project, "remote", "add", "origin", remote);
git(project, "push", "-u", "origin", "main");
git(temp, "clone", remote, manual);
git(
  manual,
  "-c",
  "user.name=River Peer",
  "-c",
  "user.email=peer@example.test",
  "commit",
  "--allow-empty",
  "-m",
  "Advance the upstream",
);
git(manual, "push");
for (let index = 0; index < 24; index++)
  git(project, "branch", `sample/ref-${String(index).padStart(2, "0")}`);
await writeFile(
  join(project, "src/index.js"),
  "export const version = 2;\nexport const batchSize = 250;\n",
);
await writeFile(join(project, "notes.md"), "Review sample documents before release.\n");
const group = join(temp, "Repository Group");
const childA = join(group, "apps", "alpha");
const childB = join(group, "beta");
const nested = join(project, "nested", "tool");
for (const [path, branch] of [
  [childA, "alpha"],
  [childB, "beta"],
  [nested, "nested"],
]) {
  await mkdir(path, { recursive: true });
  git(path, "init", "-b", branch);
  git(
    path,
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.test",
    "commit",
    "--allow-empty",
    "-m",
    branch,
  );
}
await writeFile(join(project, ".git", "info", "exclude"), "/nested/\n");
await writeFile(join(childB, "child.txt"), "A separate repository\n");
const scrollFiles = Array.from({ length: 36 }, (_, i) =>
  join(project, `scroll-sample-${String(i).padStart(2, "0")}.txt`),
);
const originalReadme = await readFile(join(project, "README.md"));

const plugin = join(repo, "plugins/git-workspace");
for (const name of ["lumo.plugin.json", "panel.html", "icon.svg"])
  await copyFile(join(plugin, name), join(packaged, name));
const automation = String.raw`
;(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (fn, detail, attempts = 400) => {
    for (let i = 0; i < attempts; i++) { const result = await fn(); if (result) return result; await wait(50); }
    throw Error("Plugin timeout: " + detail + " / " + document.body.innerText);
  };
  const button = (name, root = document) => [...root.querySelectorAll("button")].find(item => !item.disabled && (item.getAttribute("aria-label") === name || item.textContent.trim() === name));
  const click = async (name, root) => (await until(() => button(name, root), name)).click();
  const choose = async (label, name) => {
    const trigger = await until(() => document.querySelector('[role="combobox"][aria-label="' + label + '"]:not([disabled])'), label);
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const option = await until(() => [...document.querySelectorAll('[role="option"]')].find(item => item.textContent.trim() === name), name);
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  };
  const check = (value, detail) => { if (!value) throw Error(detail); };
  const enter = (element, text) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const go = label => click(label, document.querySelector(".git-navigation"));
  const visible = text => document.querySelector(".git-content")?.innerText.includes(text);
  const fillsBelowToolbar = (selector) => {
    const content = document.querySelector(".git-content").getBoundingClientRect();
    const view = document.querySelector(selector)?.getBoundingClientRect();
    return view && view.left === content.left && view.right === content.right &&
      Math.abs(view.top - content.top) < 2 && view.bottom >= content.bottom - 2;
  };
  try {
    await lumo.invoke("qa.progress", { step: "plugin-started" });
    await until(() => document.querySelector("h1")?.textContent === "River Search", "root discovery from a project subdirectory");
    await until(() => document.documentElement.clientWidth >= 870, "wide plugin surface");
    const lanes = await until(() => {
      const panes = [...document.querySelectorAll(".git-board > .git-card")].map(pane => pane.getBoundingClientRect());
      return panes.length === 3 && panes.every(pane => pane.width > 0) && panes;
    }, "three workspace panes");
    check(lanes.every(pane => pane.y === lanes[0].y) && lanes[0].right <= lanes[1].left + 1 && lanes[1].right <= lanes[2].left + 1, "workspace panes are side by side");
    check(!document.querySelector(".git-summary-source"), "auto detection");
    await click("选择仓库");
    await click("River Mirror", await until(() => document.querySelector("dialog[open]"), "repository picker opens"));
    await until(() => document.querySelector("h1")?.textContent === "River Mirror" && document.querySelector(".git-summary")?.textContent.includes("手动绑定"), "manual repository binding");
    await click("选择仓库");
    await click("恢复自动识别", await until(() => document.querySelector("dialog[open]"), "repository picker reopens"));
    await until(() => document.querySelector("h1")?.textContent === "River Search" && !document.querySelector(".git-summary-source"), "restore automatic discovery");
    await click("选择仓库");
    await click("Repository Group", await until(() => document.querySelector("dialog[open]"), "choose a directory containing repositories"));
    await until(() => document.querySelector(".git-repository-select")?.textContent === "beta", "discovers children in a non-Git directory");
    await choose("当前仓库", "apps/alpha");
    await until(() => document.querySelector(".git-branch-select")?.textContent === "alpha", "switch to nested child");
    await choose("当前仓库", "beta");
    await until(() => document.querySelector(".git-branch-select")?.textContent === "beta", "switch to sibling repo");
    await click("暂存 child.txt");
    await until(() => button("取消暂存 child.txt"), "stage only in selected child repo");
    await click("选择仓库");
    await click("River Search Root", await until(() => document.querySelector("dialog[open]"), "open root with nested repository"));
    await until(() => document.querySelector(".git-repository-select")?.textContent === "River Search", "root repository first");
    await choose("当前仓库", "nested/tool");
    await until(() => document.querySelector(".git-branch-select")?.textContent === "nested", "nested git root discovered");
    await click("选择仓库");
    await click("恢复自动识别", await until(() => document.querySelector("dialog[open]"), "restore project after repo discovery"));
    await until(() => document.querySelector("h1")?.textContent === "River Search" && !document.querySelector(".git-summary-source"), "return to project repo");
    await lumo.invoke("qa.progress", { step: "binding-checked" });
    await choose("当前分支", "新建分支…");
    const newBranch = await until(() => document.querySelector('dialog[open][aria-label="新建分支"]'), "create branch from header");
    const closeIcon = newBranch.querySelector('[aria-label="关闭"]');
    check(getComputedStyle(closeIcon).borderTopWidth === "0px", "close icon is borderless");
    check(getComputedStyle(newBranch).overflow === "visible" && getComputedStyle(newBranch.querySelector(".git-dialog-body")).overflow === "auto", "only the dialog body clips scrolling content");
    await lumo.invoke("qa.progress", { step: "dialog-checked" });
    enter(newBranch.querySelector('input[type="text"], input:not([type])'), "qa/from-header");
    await click("创建分支", newBranch);
    await until(() => document.querySelector(".git-branch-select")?.textContent === "qa/from-header", "create and checkout");
    await choose("当前分支", "main");
    await until(() => document.querySelector(".git-branch-select")?.textContent === "main", "checkout main from header");
    await lumo.invoke("qa.progress", { step: "branch-checked" });
    await lumo.invoke("qa.pauseRemote");
    document.querySelector('[aria-label="刷新 Git"]').click();
    await until(() => document.querySelectorAll(".git-remote-select").length, "slow remote discovered");
    await choose("远程仓库", "slow-qa");
    await click("获取");
    await until(() => document.querySelector(".git-remote-progress"), "fetch shows pending state");
    check(button("刷新 Git") && button("选择仓库") && !button("获取"), "only conflict-prone operations block during remote fetch");
    await click("刷新 Git");
    await click("选择仓库");
    const picker = await until(() => document.querySelector('dialog[open][aria-label="选择仓库"]'), "repository picker remains available");
    await click("关闭", picker);
    await until(() => document.querySelector(".lumo-message-error")?.textContent.includes("远端 Git 操作超过") && button("获取"), "transport timeout releases toolbar actions", 1120);
    await choose("远程仓库", "origin");
    await click("获取");
    await until(() => document.querySelector('[title="落后提交"]')?.textContent.trim() === "1" && button("获取"), "fetch after timeout updates tracking ref");
    const headerTop = document.querySelector(".git-chrome").getBoundingClientRect().top;
    await click("拉取");
    await until(() => document.querySelector('[title="落后提交"]')?.textContent.trim() === "0" && button("拉取"), "pull applies the upstream commit");
    const toast = await until(() => document.querySelector(".lumo-message-success"), "remote success displayed as a Message");
    check(getComputedStyle(toast.parentElement).position === "fixed" && headerTop === document.querySelector(".git-chrome").getBoundingClientRect().top, "success message does not move the header");
    await lumo.invoke("qa.progress", { step: "remote-recovery" });
    const content = document.querySelector(".git-content");
    const chrome = document.querySelector(".git-chrome");
    const start = chrome.getBoundingClientRect().top;
    const spacer = document.createElement("div");
    spacer.style.height = "150vh";
    content.append(spacer);
    content.scrollTop = 160;
    check(content.scrollTop === 160 && window.scrollY === 0 && chrome.getBoundingClientRect().top === start, "only Git content scrolls");
    spacer.remove();
    await lumo.invoke("qa.addScrollFixture");
    document.querySelector('[aria-label="刷新 Git"]').click();
    await click("README.md");
    const diffScroll = await until(() => document.querySelector(".git-worktree .git-patch pre"), "scrollable patch");
    const fileScroll = document.querySelector(".git-file-scroll");
    const bounds = [...document.querySelectorAll(".git-worktree .git-card-title, .git-worktree .git-path")];
    const positions = bounds.map(element => element.getBoundingClientRect().top);
    content.scrollTop = 0;
    fileScroll.scrollTop = 220;
    check(fileScroll.scrollTop > 0 && diffScroll.scrollTop === 0 && content.scrollTop === 0, "file list scrolls independently");
    const fileOffset = fileScroll.scrollTop;
    diffScroll.scrollTop = 200;
    diffScroll.scrollLeft = diffScroll.scrollWidth;
    check(diffScroll.scrollTop > 0 && diffScroll.scrollLeft > 0 && fileScroll.scrollTop === fileOffset && content.scrollTop === 0, "patch scrolls on both axes independently");
    const patchRows = [...diffScroll.querySelectorAll("[data-kind]")];
    check(patchRows.every(row => Math.abs(row.getBoundingClientRect().width - diffScroll.scrollWidth) < 2), "short and long diff rows cover the full horizontal scroll width");
    check(bounds.every((element, i) => element.getBoundingClientRect().top === positions[i]), "card headings and diff path stay fixed");
    check(diffScroll.scrollLeft + diffScroll.clientWidth >= diffScroll.scrollWidth - 1, "can reach the end of the longest line");
    await lumo.invoke("qa.progress", { step: "worktree-scroll" });
    await lumo.invoke("qa.removeScrollFixture");
    document.querySelector('[aria-label="刷新 Git"]').click();
    await until(() => !document.querySelector('[title="README.md"].git-file-link'), "scroll fixture removed");
    await click("src/index.js");
    await until(() => visible("+export const batchSize = 250;"), "unstaged patch");
    const file = document.querySelector('.git-file-link[title="src/index.js"]');
    const transfer = new DataTransfer();
    file.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    const target = await until(() => document.querySelector('.git-branch-lane-body[data-drop-target="true"] .git-commit-composer textarea'), "staging drop target");
    check(!target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer })), "composer accepts file drop");
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    await until(() => document.querySelector('[aria-label="取消暂存 src/index.js"]') && !document.querySelector('[aria-label="取消暂存 src/index.js"]').disabled, "drag moves file to staged");
    check(document.querySelector('.git-file-link[title="src/index.js"][aria-pressed="true"]'), "diff selection follows staged file");
    document.querySelector('[aria-label="取消暂存 src/index.js"]').click();
    const stage = await until(() => document.querySelector('[aria-label="暂存 src/index.js"]'), "stage button");
    stage.click();
    await until(() => document.querySelector('[aria-label="取消暂存 src/index.js"]'), "staged file");
    document.querySelector('[aria-label="取消暂存 src/index.js"]').click();
    await until(() => document.querySelector('[aria-label="暂存 src/index.js"]'), "unstaged again");
    document.querySelector('[aria-label="暂存 src/index.js"]').click();
    await until(() => document.querySelector('[aria-label="取消暂存 src/index.js"]'), "stage again");
    const composer = document.querySelector(".git-commit-composer");
    const textarea = composer.querySelector("textarea");
    const submit = composer.querySelector('[type="submit"]');
    const composerBounds = composer.getBoundingClientRect();
    const submitBounds = submit.getBoundingClientRect();
    check(submitBounds.top >= textarea.getBoundingClientRect().bottom && composerBounds.right - submitBounds.right < 9 &&
      composerBounds.bottom - submitBounds.bottom < 9, "commit action sits inside the composer at its bottom right");
    const staged = document.querySelector(".git-staging").getBoundingClientRect();
    check(staged.bottom <= composerBounds.top, "staging list stays above the commit composer");
    check(!document.querySelector(".git-branch-info").open, "secondary branch records are collapsed by default");
    check(getComputedStyle(document.querySelector(".git-file-row[data-selected]")).backgroundColor !== "rgba(0, 0, 0, 0)", "selected background belongs to the complete row");
    await click("Agent 生成提交说明");
    await until(() => textarea.value === "Tune batch size", "Agent output fills the editable commit message");
    await go("提交图");
    await go("工作区");
    check((await until(() => document.querySelector(".git-commit-composer textarea"), "return to draft")).value === "Tune batch size", "draft survives view changes");
    await click("提交已暂存文件");
    await until(() => !document.querySelector('[aria-label="取消暂存 src/index.js"]'), "commit cleared the index");
    document.querySelector(".git-branch-info summary").click();
    await until(() => [...document.querySelectorAll(".git-lane-commit")].find(item => item.textContent.includes("Tune batch size")), "new commit in branch timeline").then(item => item.click());
    await until(() => document.querySelector('.git-board [aria-label="提交差异"] pre')?.textContent.includes("+export const batchSize = 250;"), "outgoing commit opens in the workspace inspector");
    await click("返回文件差异");
    await until(() => document.querySelector('.git-board [aria-label="文件差异"]'), "return to working changes");
    await click("feature/batch-index", document.querySelector(".git-lane-branches"));
    await until(() => document.querySelector(".git-lane-identity strong")?.textContent === "feature/batch-index", "browse another branch without checking it out");
    check(document.querySelector(".git-branch-select")?.textContent === "main", "browsing the branch preserves the current checkout");
    await go("提交图");
    await until(() => visible("Merge batch indexing") && document.querySelectorAll("svg.git-lanes path").length > 4, "commit graph and merge edges");
    await until(() => document.querySelector(".graph-area .git-inspect .git-patch :is(pre,.git-patch-paired)"), "default commit preview");
    check(fillsBelowToolbar(".graph-area"), "graph uses the whole content region");
    const merge = [...document.querySelectorAll(".git-commit-row")].find(item => item.textContent.includes("Merge batch indexing"));
    merge.click();
    await until(() => document.querySelector(".git-commit-heading summary strong")?.textContent === "Merge batch indexing" && document.querySelector(".git-diff-preview"), "selected commit preview");
    check(!document.querySelector(".git-commit-heading details").open, "commit metadata is collapsed by default");
    const graphWidth = document.querySelector(".git-graph").getBoundingClientRect().width;
    check(document.querySelector(".git-diff-preview").getBoundingClientRect().width > graphWidth, "commit diff gets more width than the graph list");
    await lumo.invoke("qa.progress", { step: "graph", width: document.documentElement.clientWidth });
    await click("在比较中打开");
    await until(() => visible("src/index.js"), "compare from graph");
    await until(() => visible("+export const batchSize = 100;"), "commit compare patch");
    check(fillsBelowToolbar(".git-compare"), "comparison uses the whole content region");
    await until(() => document.querySelector('.git-diff-item[aria-pressed="true"]')?.textContent.includes("src/index.js"), "first diff selected");
    await click("比较", document.querySelector(".git-compare-form"));
    await until(() => visible("+export const batchSize = 100;"), "repeat compare submission");
    await go("分支与 Stash");
    const branches = await until(() => document.querySelector('[aria-label="分支与标签"]'), "branches");
    check(fillsBelowToolbar(".git-branches"), "branch and stash panes use the whole content region");
    await click("与当前分支比较 feature/batch-index", branches);
    await until(() => document.querySelector('.git-compare-form [aria-label="目标"]')?.textContent === "refs/heads/feature/batch-index", "branch comparison opens with target preselected");
    await go("分支与 Stash");
    const currentBranches = await until(() => document.querySelector('[aria-label="分支与标签"]'), "back to branches");
    enter(currentBranches.querySelector("input"), "qa/branch");
    await click("创建分支", currentBranches);
    await until(() => visible("qa/branch"), "branch creation");
    const row = [...currentBranches.querySelectorAll(".git-ref-row")].find(item => item.textContent.includes("qa/branch"));
    await click("切换", row);
    await until(() => document.querySelector(".git-branch")?.textContent === "qa/branch", "branch switched");
    const stash = document.querySelector('[aria-label="Stash"]');
    enter(stash.querySelector("input"), "Keep review notes");
    await click("搁置变更", stash);
    await until(() => visible("Keep review notes"), "stash save");
    await click("应用", stash);
    await until(() => document.querySelector(".lumo-message-success"), "stash apply");
    await click("删除", stash);
    await click("确认", document.querySelector("dialog"));
    await until(() => visible("没有搁置记录"), "stash drop");
    const main = await until(() => [...currentBranches.querySelectorAll(".git-ref-row")].find(item => item.querySelector('[title="main"]')), "main branch row");
    await click("切换", main);
    await until(() => document.querySelector(".git-branch")?.textContent === "main", "back on main");
    await go("工作区");
    check(!button("授予 Agent 写权限") && !button("撤销 Agent 写权限"), "no manual Git grant");
    check(document.querySelector(".git-header").contains(button("推送")), "push in fixed header");
    await lumo.invoke("qa.run");
    await go("Agent 历史");
    await until(async () => {
      if (visible("River Agent")) return true;
      const refresh = document.querySelector('[aria-label="刷新 Git"]');
      if (!refresh.disabled) refresh.click();
      await wait(750);
      return visible("River Agent");
    }, "Agent history populated");
    await click("比较前后提交");
    await until(() => visible("agent-result.txt"), "Agent run compares exact commits");
    await go("工作区");
    await click("推送");
    await click("确认", document.querySelector("dialog"));
    await until(() => document.querySelector(".lumo-message-success"), "push finished");
    const verifyTheme = async (mode, base = mode, accent = "#7769b2") => {
      const host = await lumo.invoke("qa.theme", { mode, base, accent });
      await until(() => {
        const panel = getComputedStyle(document.documentElement);
        return document.documentElement.dataset.theme === base &&
          Object.entries(host).every(([name, value]) => panel.getPropertyValue(name).trim() === value) &&
          getComputedStyle(document.querySelector(".git-header")).backgroundColor === getComputedStyle(document.querySelector(".git-card")).backgroundColor;
      }, "plugin uses the host theme " + mode);
    };
    await verifyTheme("light");
    await verifyTheme("custom", "light", "#365f96");
    await verifyTheme("dark");
    await go("提交图");
    await until(() => visible("Agent: record index verification"), "updated graph");
    await lumo.invoke("qa.progress", { step: "dark", width: document.documentElement.clientWidth });
    check(document.documentElement.scrollWidth <= document.documentElement.clientWidth, "layout has horizontal overflow");
    await go("托管");
    await until(() => visible("远程合并请求"), "hosting tab");
    check(fillsBelowToolbar(".forge-workbench"), "hosting uses the whole content region");
    (await until(() => document.querySelector('button[aria-label="账号连接"]:not([disabled])'), "account settings")).click();
    const accountDialog = await until(() => document.querySelector("dialog[open]"), "account dialog");
    await click("手动使用访问令牌", accountDialog);
    const token = await until(() => document.querySelector(".forge-token-input"), "token field");
    const field = token.querySelector("input").getBoundingClientRect();
    const reveal = token.querySelector("button").getBoundingClientRect();
    check(field.right < reveal.left && Math.abs(field.top - reveal.top) < 3, "token and reveal share a row");
    await click("取消", token.closest("dialog"));
    if (LIVE_GITHUB) {
      const hosting = document.querySelector(".forge-repo-form");
      enter(hosting.querySelector("input"), "https://github.com/rust-lang/rust");
      await click("加载", hosting);
      await until(() => document.querySelector(".forge-request-item"), "live GitHub pull request list");
      document.querySelector(".forge-request-item").click();
      await until(() => document.querySelector(".forge-request-detail"), "live GitHub pull request detail");
    }
    await lumo.invoke("qa.progress", { step: "hosting" });
    await lumo.invoke("qa.narrow");
    await until(() => document.documentElement.clientWidth <= 430, "narrow native layout");
    await go("工作区");
    await click("notes.md");
    await until(() => document.querySelector('.git-board .git-inspect pre')?.getBoundingClientRect().width > 0, "compact file opens inline inspector");
    check(!document.querySelector(".git-board-panes"), "workspace should use one continuous view");
    check([".git-files", ".git-inspect", ".git-branch-lane"].every(selector =>
      document.querySelector(".git-board " + selector)?.getBoundingClientRect().height > 0), "compact file list, diff and commit area remain visible");
    check(document.querySelector(".git-branch-lane-body").hidden, "compact commit drawer starts collapsed");
    await click("准备提交");
    const compactComposer = await until(() => {
      const input = document.querySelector('.git-board .git-commit-composer textarea');
      return input?.getBoundingClientRect().height > 0 && input;
    }, "compact composer remains accessible");
    enter(compactComposer, "Compact draft");
    await until(() => compactComposer.value === "Compact draft", "compact composer accepts input");
    document.querySelector(".git-commit-toggle").click();
    await until(() => document.querySelector(".git-branch-lane-body").hidden, "commit drawer closes");
    document.querySelector(".git-commit-toggle").click();
    await until(() => !document.querySelector(".git-branch-lane-body").hidden, "commit drawer reopens");
    check(compactComposer.value === "Compact draft", "closing the drawer preserves the draft");
    check(document.querySelector(".git-content").scrollHeight <= document.querySelector(".git-content").clientHeight + 1, "compact workspace fits without a whole-page scrollbar");
    await go("比较");
    await until(() => document.querySelector(".git-compare-results"), "narrow compare");
    const controls = [...document.querySelectorAll(".git-compare-form button")];
    check(controls.length === 5 && controls.every(node => node.getBoundingClientRect().height === 36), "equal comparison control heights");
    check(document.documentElement.scrollWidth <= document.documentElement.clientWidth, "narrow compare has horizontal overflow");
    await go("提交图");
    await until(() => visible("Agent: record index verification"), "narrow graph");
    check(document.documentElement.scrollWidth <= document.documentElement.clientWidth, "narrow layout has horizontal overflow");
    await lumo.invoke("qa.done", { passed: true, multiRepository: true, generatedDraft: true, messageOverlay: true, stagingLayout: true, workspaceBoard: true, compactBoard: true, branchInspector: true, fillLayout: true, manual: true, hosting: true, liveHosting: LIVE_GITHUB, rightDockOnly: true, themeParity: true, narrow: true, auto: true, stage: true, dragStage: true, commit: true, commitComposer: true, commitDraft: true, dialogLayout: true, borderlessClose: true, graph: true, compare: true, branch: true, branchCompare: true, composerBranch: true, headerBranch: true, contentScroll: true, independentPatchScroll: true, tokenRow: true, stash: true, agentMcp: true, agentHistory: true, fetch: true, pull: true, push: true, timeoutRecovery: true, dark: true });
  } catch (error) {
    await lumo.invoke("qa.done", { passed: false, error: String(error), stack: String(error.stack || ""), body: document.body.innerText });
  }
})();
`.replaceAll("LIVE_GITHUB", String(process.env.LUMO_GIT_QA_SKIP_LIVE !== "1"));
await writeFile(
  join(packaged, "index.js"),
  (await readFile(join(plugin, "index.js"), "utf8")) + automation,
);

let finish;
const result = new Promise((resolve) => {
  finish = resolve;
});
const server = createServer(async (request, response) => {
  if (request.url.startsWith("/slow.git/")) return;
  response.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const part of request) raw += part;
  if (request.url === "/done") finish(JSON.parse(raw));
  else if (request.url === "/pause-remote") {
    git(
      project,
      "remote",
      "add",
      "slow-qa",
      "http://127.0.0.1:" + server.address().port + "/slow.git",
    );
  } else if (request.url === "/add-scroll-fixture") {
    await Promise.all(scrollFiles.map((path) => writeFile(path, "Additional index sample\n")));
    await writeFile(
      join(project, "README.md"),
      [
        "# River Search",
        "short",
        "long:" + "0123456789".repeat(48),
        ...scrollFiles.map((_, i) => "index sample " + i),
        "",
      ].join("\n"),
    );
  } else if (request.url === "/remove-scroll-fixture") {
    await Promise.all(scrollFiles.map((path) => rm(path)));
    await writeFile(join(project, "README.md"), originalReadme);
  } else {
    const report = JSON.parse(raw);
    console.log(raw);
    if (report.step === "plugin-error") finish({ passed: false, error: report.error });
    if (
      process.env.LUMO_GIT_QA_SCREENSHOTS === "1" &&
      ["worktree-scroll", "graph", "dark", "hosting"].includes(report.step)
    ) {
      try {
        execFileSync("screencapture", ["-x", join(output, report.step + ".png")], {
          timeout: 5000,
        });
      } catch {
        /* screen recording depends on host permissions */
      }
    }
  }
  response.end("ok");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;

const source = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useHub } from "./lib/store";
import { call } from "./lib/bridge";
import { applyTheme, initializeTheme } from "./lib/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import "./styles.less";
import "./theme.less";
import "./onboarding.less";
import "./quick-starts.less";

const id = "lumo.git-workspace", session = "git-qa";
const cwd = ${JSON.stringify(project)};
const agent = {id: "codex", name: "River Agent", protocol: "codex", command: ${JSON.stringify(process.execPath)},
  args: [${JSON.stringify(join(repo, "scripts/fixtures/git-workspace-peer.mjs"))}]};
const endpoint = ${JSON.stringify(endpoint)};
const report = (path, value) => fetch(endpoint + path, { method: "POST", body: JSON.stringify(value) });
const until = async (fn, reason) => {
  for (let i = 0; i < 500; i++) { const result = await fn(); if (result) return result; await new Promise(r => setTimeout(r, 50)); }
  throw Error(reason);
};
window.__gitQA = async (method, args) => {
  if (method === "qa.done") return report("/done", args).then(() => null);
  if (method === "qa.progress") return report("/progress", args).then(() => null);
  if (method === "qa.pauseRemote") return report("/pause-remote", {}).then(() => null);
  if (method === "qa.addScrollFixture") return report("/add-scroll-fixture", {}).then(() => null);
  if (method === "qa.removeScrollFixture") return report("/remove-scroll-fixture", {}).then(() => null);
  if (method === "qa.theme") {
    applyTheme(args);
    const styles = getComputedStyle(document.documentElement);
    const names = ["--surface", "--accent", "--text", "--border", "--workbench-toolbar", "--workbench-selection"];
    return Object.fromEntries(names.map(name => [name, styles.getPropertyValue(name).trim()]));
  }
  if (method === "qa.narrow") {
    useHub.getState().update({ toolWidth: 380 });
    await getCurrentWindow().setSize(new LogicalSize(900, 760));
    return null;
  }
  if (method === "qa.run") {
    await call("run_agent", { request: { runId: "git-fixture-run", sessionId: session, cwd, agent,
      prompt: "Record the index verification result", permissionMode: "auto" } });
    const done = await until(async () => {
      const receipt = await call("host_command_receipt", { commandId: "git-fixture-run" });
      return ["succeeded", "failed", "cancelled"].includes(receipt?.status) ? receipt : null;
    }, "agent execution timeout");
    if (done.status !== "succeeded") throw Error(JSON.stringify(done));
    return null;
  }
};
localStorage.setItem("lumo.telemetry", "false");
initializeTheme();
(async () => {
  try {
    const plugin = await call("install_plugin", { directory: ${JSON.stringify(packaged)} });
    await report("/progress", { step: "plugin-installed" });
    const seed = { agents: [agent], detections: [{id: "codex", installed: true}],
      libraryRoot: await call("library_directory"), plugins: [],
      workspaces: [{id: "river", name: "River Search", path: cwd + "/src"}, {id: "mirror", name: "River Mirror", path: ${JSON.stringify(manual)}}, {id: "group", name: "Repository Group", path: ${JSON.stringify(group)}}, {id: "root", name: "River Search Root", path: cwd}], activeWorkspace: "river", activeSession: session,
      petEnabled: false, activityFloatEnabled: false, toolWidth: 940,
      sessions: [{id: session, name: "Git 验收", workspaceId: "river", agentId: "codex", mode: "single",
        roleIds: [], profileId: "", nativeIds: {}, messages: [], status: "idle", permissionMode: "auto", created: Date.now()}] };
    useHub.setState({ ...seed, detect: async () => {}, scan: async () => {} });
    await useHub.getState().save();
    createRoot(document.getElementById("root")).render(<App initialOnboarding={false}/>);
    await until(() => useHub.getState().ready, "store startup");
    await report("/progress", { step: "store-ready" });
    if (plugin.manifest.contributes.sidebar || document.querySelector('.sidebar button[title="代码托管"], .sidebar button[aria-label="代码托管"]')) {
      throw Error("Git plugin appears in the left rail");
    }
    const currentBranch = () => document.querySelector(".project-git-branch");
    (await until(currentBranch, "composer branch without plugin")).click();
    await until(() => document.querySelector(".project-git-branches"), "fallback branch picker");
    const switchTo = name => [...document.querySelectorAll(".project-git-branches button")].find(button => !button.disabled && button.textContent.trim() === name);
    (await until(() => switchTo("feature/batch-index"), "fallback branch option")).click();
    await until(() => currentBranch()?.textContent.trim() === "feature/batch-index", "branch switched in composer");
    currentBranch().click();
    (await until(() => switchTo("main"), "switch back in fallback")).click();
    await until(() => currentBranch()?.textContent.trim() === "main", "composer restored main");
    useHub.getState().update({ plugins: [{ ...plugin, enabled: true }] });
    await useHub.getState().save();
    (await until(() => currentBranch()?.getAttribute("aria-label")?.includes("打开代码托管") && currentBranch(), "composer branch with plugin")).click();
    await until(() => useHub.getState().pluginId === id && useHub.getState().pluginSurface === "tool" && useHub.getState().page === "workbench", "plugin did not open in the right dock");
  } catch (error) { await report("/done", { passed: false, error: String(error), stack: String(error.stack || ""), body: document.body.innerText }); }
})();
`;
let native, timer;
try {
  await build({
    root: join(repo, "apps/desktop"),
    configFile: join(repo, "apps/desktop/vite.config.ts"),
    build: { outDir: join(output, "app"), emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "git-workspace-qa-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === join(repo, "apps/desktop/src/main.tsx")) return source;
          if (id === join(repo, "apps/desktop/src/App.tsx"))
            return code.replace("void initClientUpdates()", "void 0");
          if (id === join(repo, "apps/desktop/src/components/PluginHost.tsx"))
            return code.replace(
              'setLoadError(String(data.error || "插件执行失败"));',
              `setLoadError(String(data.error || "插件执行失败"));
          void fetch(${JSON.stringify(endpoint + "/progress")}, {method:"POST",body:JSON.stringify({step:"plugin-error",error:data.error})});`,
            );
          if (id === join(repo, "apps/desktop/src/lib/plugins/dispatcher.ts"))
            return code.replace(
              "    const requestStartedAt = performance.now();",
              '    if (method.startsWith("qa.")) return (window as any).__gitQA(method, args);\n    const requestStartedAt = performance.now();',
            );
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  const identifier = "studio.lumo.qa.git-" + Date.now();
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      productName: "Lumo Git QA",
      build: { beforeBuildCommand: "", frontendDist: join(output, "app") },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Lumo · Git 验收",
            width: 1400,
            height: 860,
            minWidth: 900,
            minHeight: 650,
          },
        ],
      },
    }),
  );
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        join(repo, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      {
        cwd: join(repo, "apps/desktop"),
        stdio: "inherit",
        env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error("Native build failed " + code)),
    );
  });
  const binary = join(output, "native-lumo");
  await copyFile(join(repo, "apps/desktop/src-tauri/target/debug/lumo"), binary);
  native = spawn(binary, [], {
    stdio: "inherit",
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1" },
  });
  const report = await Promise.race([
    result,
    new Promise((done) => {
      timer = setTimeout(() => done({ passed: false, error: "native UI timeout" }), 160000);
    }),
  ]);
  await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(git(remote, "rev-parse", "main"), git(project, "rev-parse", "main"));
  assert.match(
    git(project, "log", "-2", "--format=%s"),
    /Agent: record index verification\nTune batch size/,
  );
  assert.equal(git(project, "status", "--short"), "?? notes.md");
  assert.equal(git(childB, "diff", "--cached", "--name-only"), "child.txt");
  assert.equal(git(childA, "status", "--short"), "");
  assert.match(git(project, "for-each-ref", "refs/lumo/agent-runs"), /refs\/lumo\/agent-runs/);
  assert.equal(git(remote, "for-each-ref", "refs/lumo/agent-runs"), "");
  console.log("PASS native Git plugin + Agent MCP + real bare remote");
} finally {
  clearTimeout(timer);
  if (native?.exitCode === null) native.kill();
  server.close();
  server.closeAllConnections();
  await rm(temp, { recursive: true, force: true });
}
