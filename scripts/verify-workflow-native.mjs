import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

const repository = resolve(import.meta.dirname, "..");
const output = join(repository, "work/workflow-native");
const temp = await mkdtemp(join(tmpdir(), "lumo-workflow-"));
const project = join(temp, "project");
const packaged = join(temp, "plugin");
const log = join(temp, "turns.jsonl");
await mkdir(join(project, ".lumo/knowledge"), { recursive: true });
await mkdir(join(project, ".lumo/skills/author"), { recursive: true });
await mkdir(packaged);
await writeFile(log, "");
const fixtureMcp = join(temp, "fixture-mcp.mjs");
await writeFile(fixtureMcp, `
import{createInterface}from"node:readline";
for await (const line of createInterface({input:process.stdin})){
  const request=JSON.parse(line);
  if(request.params?.name!=="ping_fixture") throw Error("unexpected MCP call");
  console.log(JSON.stringify({jsonrpc:"2.0",id:request.id,result:{content:[{type:"text",text:"MCP_CONTEXT_OK"}]}}));
}
`);
const resources = [];
for (const [id, name, contents] of [
  ["shared", "验收共享资料", "# sharedorbit\n\nsharedorbit SHARED_CONTEXT_OK"],
  ["local", "验收撰写资料", "# nodeorbit\n\nnodeorbit NODE_CONTEXT_OK"],
  ["unbound", "未绑定资料", "# unboundorbit\n\nUNBOUND_CONTEXT"],
]) {
  const path = join(project, ".lumo/knowledge", id + ".md");
  await writeFile(path, contents);
  resources.push({ id, name, path, content: contents, enabled: true, kind: "knowledge" });
}
const skill = join(project, ".lumo/skills/author/SKILL.md");
await writeFile(skill, "AUTHOR_SKILL");
resources.push({ id: "skill", name: "验收写作 Skill", path: skill, content: "AUTHOR_SKILL", enabled: true, kind: "skill" });
resources.push({
  id: "mcp", name: "验收工具 MCP", path: join(project, ".lumo/mcp/fixture.json"), enabled: true, kind: "mcp",
  content: JSON.stringify({ mcpServers: { workflow_fixture: { command: process.execPath, args: [fixtureMcp] } } }),
});

const pluginDirectory = join(repository, "plugins/workflow-studio");
for (const name of ["lumo.plugin.json", "panel.html", "icon.svg"])
  await copyFile(join(pluginDirectory, name), join(packaged, name));

const pluginQA = String.raw`
;(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, name) => {
    for (let i = 0; i < 200; i++) {
      const value = predicate();
      if (value) return value;
      await wait(30);
    }
    throw Error("Plugin timeout: " + name);
  };
  const step = (id, name, kind, index, fields = {}) => ({
    id, name, kind, x: 46 + index * 224, y: 148, prompt: "完成本节点任务",
    next: "", pass: "", fail: "", roleId: "", agentId: "",
    skillIds: [], mcpIds: [], knowledgeIds: [], ...fields,
  });
  const definition = (id, name, nodes) => ({
    version: 2, id, name, description: "编写、审核和交付", start: nodes[0].id,
    maxSteps: 20, knowledgeIds: ["shared"], nodes,
  });
  const choose = async (label, name) => {
    const select = await until(() => document.querySelector('[role=combobox][aria-label="' + label + '"]:not([disabled])'), label);
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const option = await until(() => [...document.querySelectorAll('[role=option]')].find(item => item.textContent.trim() === name), name);
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await until(() => select.textContent.includes(name), label + " shows " + name);
  };
  try {
    await until(() => document.querySelector(".management") && !document.querySelector(".lumo-loading-overlay"), "management ready");
    await lumo.invoke("workflow.save", { workflow: definition("delivery-workflow", "交付子工作流", [
      step("deliver", "交付", "custom", 0, { prompt: "交付结果 {{input}} / {{context.evidence}}" }),
    ]) });
    const saved = await lumo.invoke("workflow.save", { workflow: definition("qa-workflow", "验收返工流程", [
      step("writer", "撰写", "role", 0, { next: "review", roleId: "author", agentId: "workflow-author", model: { agentId: "workflow-author", id: "author-fixture-model" }, skillIds: ["skill"], mcpIds: ["mcp"], knowledgeIds: ["local"], outputKey: "draft", shareKey: "evidence" }),
      step("review", "审核", "review", 1, { pass: "tool", fail: "writer", roleId: "reviewer", model: { agentId: "codex", id: "reviewer-fixture-model" }, prompt: "审查 {{outputs.draft}}" }),
      step("tool", "核对工具", "tool", 2, { next: "subflow", tool: { resourceId: "mcp", server: "workflow_fixture", name: "ping_fixture" } }),
      step("subflow", "整理交付", "workflow", 3, { childId: "delivery-workflow", prompt: "{{previous}}" }),
    ]) });
    await lumo.invoke("workflow.save", { workflow: definition("qa-ask", "发布前核对", [
      step("question", "补充发布范围", "ask", 0, { askMode: "text", next: "approval", outputKey: "scope", shareKey: "release_scope", prompt: "请补充这次发布的目标范围。" }),
      step("approval", "确认发布范围", "ask", 1, { askMode: "confirm", pass: "finish", fail: "revise", prompt: "确认按以下范围继续？\n{{outputs.scope}}" }),
      step("revise", "补充修改意见", "ask", 2, { askMode: "text", next: "", prompt: "请补充修改意见。\n{{context.release_scope}}" }),
      step("finish", "已确认的发布交接", "custom", 3, { prompt: "交付结果 {{context.release_scope}} / {{previous}}" }),
    ]) });
    const stored = (await lumo.invoke("workflow.list")).find(item => item.id === "qa-workflow");
    if (stored.nodes[0].model?.id !== "author-fixture-model" || stored.nodes[1].model?.agentId !== "codex" ||
        stored.nodes[1].fail !== "writer" || stored.nodes[3].childId !== "delivery-workflow") throw Error("Reloaded workflow differs from saved graph");
    const button = name => Array.from(document.querySelectorAll("button")).find(item =>
      (item.getAttribute("aria-label") || item.textContent.trim()) === name);
    button("新建工作流").click();
    await until(() => button("添加节点"), "editor");
    await choose("执行 Agent", "验收 Agent author");
    await until(() => button("刷新模型列表"), "model catalog loaded");
    await choose("执行模型", "author workflow model");
    await choose("执行 Agent", "验收 Agent reviewer");
    await until(() => document.querySelector('[aria-label="执行模型"]')?.textContent.includes("使用默认设置"), "Agent change resets model");
    button("添加节点").click();
    const askNode = await until(() => button("添加询问用户节点"), "question node in palette");
    askNode.click();
    await choose("询问方式", "执行确认");
    await until(() => [...document.querySelectorAll(".route-tag")].some(tag => tag.textContent === "拒绝"), "confirmation route");
    button("删除节点「询问用户」").click();
    await until(() => document.querySelectorAll(".canvas-card").length === 1, "remove question node");
    button("添加节点").click();
    const item = await until(() => button("添加自定义节点"), "node palette");
    const styles = getComputedStyle(item);
    if (styles.backgroundColor !== "rgba(0, 0, 0, 0)") throw Error("Host style filled an unselected palette row");
    item.click();
    await until(() => document.querySelectorAll(".canvas-card").length === 2, "add standalone node");
    button("删除节点「自定义节点」").click();
    await until(() => document.querySelectorAll(".canvas-card").length === 1, "delete node");
    button("撤销").click();
    await until(() => document.querySelectorAll(".canvas-card").length === 2, "undo node deletion");
    button("重做").click();
    await until(() => document.querySelectorAll(".canvas-card").length === 1, "redo node deletion");
    const edge = document.querySelector(".edge-control");
    edge.click();
    await until(() => button("删除连线"), "select edge");
    button("删除连线").click();
    await until(() => !document.querySelector(".edge-hit"), "delete edge");
    button("保存工作流").click();
    await until(() => document.querySelector("[role=alert]")?.textContent.includes("输出未连接"), "dangling edge validation");
    button("撤销").click();
    await until(() => document.querySelector(".edge-hit"), "undo edge deletion");
    const prompt = await until(() => document.querySelector(".workflow-prompt"), "hosted prompt editor");
    // WebKit can defer programmatic focus for nested, sandboxed editables.
    // Drive the same editor transaction here; the browser test types the key.
    const editor = await until(() => prompt.editor, "hosted Tiptap view");
    prompt.dispatchEvent(new FocusEvent("focus"));
    editor.commands.insertContent("@");
    await until(() => document.querySelector(".reference-option"), "reference picker in hosted editor");
    const referenceStyle = getComputedStyle(document.querySelector(".reference-option"));
    if (referenceStyle.backgroundColor === getComputedStyle(document.querySelector("#save-workflow")).backgroundColor)
      throw Error("Reference picker inherited the primary button background");
    document.querySelector(".reference-option").click();
    const reference = await until(() => prompt.querySelector(".inline-reference"), "inline reference inserted");
    if (reference.dataset.refId !== "input") throw Error("Unexpected inline reference");
    button("流程设置").click();
    await until(() => button("导入知识"), "workflow settings");
    const steps = document.querySelector('input[type="number"]');
    button("增加数值").click();
    await until(() => steps.value === "21", "increase step limit");
    button("减少数值").click();
    await until(() => steps.value === "20", "decrease step limit");
    button("导入知识").click();
    await until(() => document.querySelector(".knowledge-import[open]"), "knowledge import dialog");
    button("文本").click();
    const name = document.querySelector(".knowledge-import input");
    const text = await until(() => document.querySelector(".knowledge-import textarea"), "text source field");
    const enter = (field, value) => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    enter(name, "工作流验收导入资料");
    enter(text, "workflowimportorbit 工作流导入资料内容。");
    button("导入并关联").click();
    await until(() => {
      const open = document.querySelector(".knowledge-import[open]");
      if (open?.querySelector("[role=alert]")?.textContent) throw Error(open.querySelector("[role=alert]").textContent);
      return !open;
    }, "knowledge import completes");
    const imported = (await lumo.invoke("workflow.catalog")).resources.find(resource => resource.name === "工作流验收导入资料");
    if (!imported || !Array.from(document.querySelectorAll(".knowledge-choice")).some(row =>
      row.innerText.includes(imported.name) && row.querySelector("input").checked)) {
      throw Error("Imported knowledge was not listed and selected");
    }
    await lumo.invoke("qa.done", { saved, editor: true, imported: imported.name });
  } catch (error) {
    await lumo.invoke("qa.done", { error: String(error.message || error), stack: String(error.stack || ""), body: document.body.innerText });
  }
})();
`;
const builtPlugin = await readFile(join(pluginDirectory, "index.js"), "utf8");
await writeFile(join(packaged, "index.js"), builtPlugin + pluginQA);

const peer = join(repository, "apps/desktop/tests/fixtures/workflow-peer.mjs");
const agents = ["reviewer", "author"].map(runner => ({
  id: runner === "reviewer" ? "codex" : "workflow-author",
  name: "验收 Agent " + runner, protocol: "codex", command: process.execPath, args: [peer, runner],
  env: { LUMO_QA_WORKFLOW_LOG: log }, color: "#777777", description: "Local QA peer",
}));
const roles = ["reviewer", "author"].map(id => ({
  id, name: id === "reviewer" ? "验收审核员" : "验收撰写者",
  identity: id === "reviewer" ? "REVIEW_ROLE" : "AUTHOR_ROLE",
  agentId: "codex", profileId: id === "reviewer" ? "fixture-custom" : "", color: "#777777",
}));
let finish;
const result = new Promise(resolve => { finish = resolve; });
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of request) raw += chunk;
  response.end("ok");
  if (request.url === "/result") finish(JSON.parse(raw));
  else console.log(raw);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useHub } from "./lib/store";
import { call } from "./lib/bridge";
import { listWorkflows, WORKFLOW_PLUGIN } from "./lib/workflows";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initializeTheme } from "./lib/theme";
import "./styles.css";
import "./theme.css";
import "./onboarding.css";
import "./quick-starts.css";
localStorage.setItem("lumo.telemetry", "false");
initializeTheme();
const state = () => useHub.getState();
const session = () => state().sessions.find(item => item.id === "workflow-qa");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, name) => {
  for (let i = 0; i < 450; i++) {
    const value = await predicate();
    if (value) return value;
    await wait(50);
  }
  throw Error("Desktop timeout: " + name + " / " + state().notice);
};
const report = (path, value) => fetch(${JSON.stringify(endpoint)} + path, { method: "POST", body: JSON.stringify(value) });
const check = (value, label) => { if (!value) throw Error(label) };
const content = () => session().messages.flatMap(message => message.blocks.map(block => block.text)).join("\\n");
const agents = ${JSON.stringify(agents)};
const detections = agents.map(agent => ({ id: agent.id, installed: true }));
const request = async extra => {
  await until(async () => (await listWorkflows(call)).length > 0, "workflow database available to the conversation");
  const composer = await until(() => Array.from(document.querySelectorAll(".tiptap")).find(editor => editor.getClientRects().length), "visible conversation composer");
  await getCurrentWindow().setFocus();
  composer.focus();
  await until(() => document.activeElement === composer, "workbench editor focus");
  await wait(250);
  document.execCommand("insertText", false, "@");
  await until(() => document.querySelector(".mention-popup"), "@ suggestions popup");
  document.execCommand("insertText", false, "验收返工");
  await until(() => [...document.querySelectorAll('[role="option"][aria-selected="true"]')]
    .find(option => option.textContent.includes("验收返工流程")), "@ workflow suggestion filtered and selected");
  composer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", code: "Enter" }));
  await until(() => composer.querySelector('[data-type="mention"]'), "rich-text workflow mention");
  document.execCommand("insertText", false, extra);
  await until(() => composer.textContent.includes(extra), "workflow task input");
  await wait(100);
  composer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", code: "Enter" }));
};
(async () => {
  try {
    const plugin = await call("install_plugin", { directory: ${JSON.stringify(packaged)} });
    const seed = {
      agents, detections, libraryRoot: await call("library_directory"), roles: ${JSON.stringify(roles)},
      profiles: [{ id: "fixture-custom", name: "继承模型", model: "inherited-model", baseUrl: "http://127.0.0.1:1", apiKey: "fixture" }], plugins: [{...plugin, enabled: true}],
      workspaces: [{id: "qa-project", name: "工作流隔离验收", path: ${JSON.stringify(project)}}],
      resources: ${JSON.stringify(resources)},
      activeWorkspace: "qa-project", activeSession: "workflow-qa",
      petEnabled: false, activityFloatEnabled: false, sidebarCollapsed: false,
      sessions: [{
        id: "workflow-qa", name: "工作流验收", renamed: true, workspaceId: "qa-project",
        agentId: "codex", mode: "single", roleIds: [], profileId: "", nativeIds: {},
        messages: [], status: "idle", permissionMode: "auto", created: Date.now(),
      }],
    };
    useHub.setState({ ...seed, detect: async () => useHub.setState({ detections, detecting: false }), scan: async () => {} });
    await state().save();
    createRoot(document.getElementById("root")).render(<App initialOnboarding={false}/>);
    await until(() => state().ready, "real store startup");
    await getCurrentWindow().setFocus();
    const menu = await until(() => document.querySelector('button[title="工作流"], button[aria-label="工作流"]'), "plugin sidebar entry");
    menu.click();
    if (state().page !== "plugin") state().update({ page: "plugin", pluginId: WORKFLOW_PLUGIN, pluginSurface: "sidebar" });
    const panel = await until(() => window.__workflowQA, "native plugin panel");
    check(!panel.error, panel.error + " " + panel.body);
    const { saved, imported } = panel;
    check(panel.editor && imported, "Hosted editor and knowledge import validation did not run");
    await report("/progress", { checked: "native canvas, inline reference insertion, undo and redo, dangling-edge validation, numeric steppers, native knowledge import and binding, SQLite save and reload" });
    state().update({ page: "workbench" });
    await request("请生成带来源的报告");
    await until(() => session().status === "completed" || session().status === "error", "workflow completion");
    check(session().status === "completed", content());
    const steps = session().messages.filter(message => message.role === "assistant");
    check(steps.length === 6, content());
    check(content().includes("未通过，转到「撰写」") && content().includes("通过，转到「核对工具」"), content());
    check(content().includes("最终交付通过") && content().includes("共执行 7 步"), content());
    await report("/progress", { checked: "rich-text @ execution, fail loop, pass branch and final delivery" });
    await request("暂停验收");
    await until(() => session().messages.filter(message => message.role === "assistant").length === 7, "active second run");
    await state().stop("workflow-qa");
    await until(() => session().status === "cancelled" && !session().workflowInProgress, "cancellation");
    check(content().includes("工作流已取消"), content());
    check(session().messages.filter(message => message.role === "assistant").length === 7, "stop dispatched another node");
    const cardButton = label => [...document.querySelectorAll(".workflow-question button")].find(button => button.textContent === label);
    const question = title => until(() => document.querySelector(".workflow-question .decision-heading strong")?.textContent === title, title);
    const waitStatus = status => until(() => session().status === status && !session().workflowInProgress, status);
    const launchQuestionFlow = () => void state().send('[@ id="workflow:qa-ask" label="发布前核对"] 请完成发布前核对', [], { mentionIds: ["workflow:qa-ask"] });
    const fillAnswer = async value => {
      const field = await until(() => document.querySelector(".workflow-question textarea"), "answer input");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      const submit = await until(() => {
        const target = cardButton("提交回答");
        return target && !target.disabled ? target : null;
      }, "answer ready");
      submit.click();
    };
    launchQuestionFlow();
    await question("补充发布范围");
    check(cardButton("提交回答").disabled, "Empty answer should be disabled");
    check(session().messages.filter(message => message.role === "assistant").length === 7, "Dispatched while waiting");
    await fillAnswer("仅内部团队");
    await question("确认发布范围");
    check(document.querySelector(".workflow-question .decision-question").textContent.includes("仅内部团队"), "Answer substitution");
    cardButton("确认执行").click();
    await waitStatus("completed");
    check(content().includes("「确认发布范围」已确认") && content().includes("已确认的发布交接完成") && content().includes("共执行 3 步"), content());
    launchQuestionFlow();
    await question("补充发布范围");
    await fillAnswer("仅预览环境");
    await question("确认发布范围");
    cardButton("拒绝执行").click();
    await question("补充修改意见");
    check(document.querySelector(".workflow-question .decision-question").textContent.includes("仅预览环境"), "Shared answer on reject branch");
    cardButton("停止流程").click();
    await waitStatus("cancelled");
    check(!state().workflowQuestions["workflow-qa"] && !document.querySelector(".workflow-question"), "Question did not clear on stop");
    await report("/progress", { checked: "native chat form, wait for text, variable substitution, confirm and reject branches, cancellation while waiting" });
    await report("/result", { passed: true, saved: saved.name, imported, questions: true, nodes: steps.map(step => ({ name: step.name, agentId: step.agentId, roleId: step.roleId })), cancellation: true, editor: true });
  } catch (error) {
    await report("/result", { passed: false, error: String(error.message || error), stack: String(error.stack || ""), popup: document.querySelector(".mention-popup")?.innerText, plugins: state().plugins.map(plugin => ({id: plugin.id, enabled: plugin.enabled, permissions: plugin.manifest.permissions})), activeElement: document.activeElement?.outerHTML.slice(0, 200), content: session() && content(), body: document.body.innerText.slice(-5000) });
  }
})();
`;

let native;
let timer;
try {
  await build({
    root: join(repository, "apps/desktop"),
    configFile: join(repository, "apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true },
    plugins: [{
      name: "native-workflow-acceptance",
      enforce: "pre",
      transform(code, id) {
        if (id === join(repository, "apps/desktop/src/main.tsx")) return source;
        if (id === join(repository, "apps/desktop/src/App.tsx"))
          return code.replace("void initClientUpdates()", "void 0");
        if (id === join(repository, "apps/desktop/src/lib/plugins/dispatcher.ts"))
          return code.replace("    const requestStartedAt = performance.now();",
            '    if (method === "qa.done") { (window as any).__workflowQA = args; return null; }\n    const requestStartedAt = performance.now();');
      },
    }],
  });
  const config = join(output, "../workflow-native-config.json");
  await writeFile(config, JSON.stringify({
    productName: "Lumo Workflow QA",
    identifier: "studio.lumo.qa.workflow-" + Date.now(),
    build: { beforeBuildCommand: "", frontendDist: output },
    bundle: { active: false, createUpdaterArtifacts: false },
    app: { windows: [{ label: "main", title: "工作流原生验收", width: 1440, height: 940 }] },
  }));
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      join(repository, "node_modules/@tauri-apps/cli/tauri.js"),
      "build", "--debug", "--no-bundle", "--config", config,
    ], { cwd: join(repository, "apps/desktop"), stdio: "inherit", env: {
      ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0",
    } });
    child.on("error", reject);
    child.on("exit", status => status === 0 ? resolve() : reject(Error("Native build failed " + status)));
  });
  const binary = join(output, "native-lumo");
  await copyFile(join(repository, "apps/desktop/src-tauri/target/debug/lumo"), binary);
  native = spawn(binary, [], { stdio: "inherit", env: {
    ...process.env, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1",
  } });
  const report = await Promise.race([result, new Promise(resolve => {
    timer = setTimeout(() => resolve({ passed: false, error: "Native test exceeded 90 seconds" }), 90000);
  })]);
  const turns = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  await writeFile(join(output, "result.json"), JSON.stringify({ ...report, turns }, null, 2));
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.deepEqual(turns.slice(0, 6).map(({ node, attempt }) => [node, attempt]),
    [["撰写", 1], ["审核", 1], ["撰写", 2], ["审核", 2], ["核对工具", 1], ["交付", 1]]);
  assert.ok(turns[0].prompt.includes("请生成带来源的报告"));
  assert.deepEqual(turns.slice(0, 4).map(({ model }) => model),
    ["author-fixture-model", "reviewer-fixture-model", "author-fixture-model", "reviewer-fixture-model"]);
  console.log("PASS native workflow graph, @ mention, Agent and role bindings, real MCP and knowledge retrieval, rework, cancellation");
} finally {
  clearTimeout(timer);
  if (native && native.exitCode === null) {
    const ended = new Promise(resolve => native.once("exit", resolve));
    native.kill();
    await ended;
  }
  server.close();
  await rm(temp, { recursive: true, force: true });
}
