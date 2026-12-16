import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { PNG } from "pngjs";

const repository = resolve(import.meta.dirname, "..");
const composerOnly = process.env.LUMO_WORKFLOW_QA_COMPOSER_ONLY === "1";
const output = resolve(
  process.env.LUMO_WORKFLOW_QA_OUTPUT || join(repository, "work/workflow-native"),
);
const imageBytes = PNG.sync.write(new PNG({ width: 4, height: 4 }));
const transportImage = composerOnly
  ? Buffer.concat([imageBytes, Buffer.alloc(7 * 1024 * 1024)])
  : imageBytes;
const temp = await mkdtemp(join(tmpdir(), "lumo-workflow-"));
const project = join(temp, "project");
const packaged = join(temp, "plugin");
const log = join(temp, "turns.jsonl");
await mkdir(join(project, ".lumo/knowledge"), { recursive: true });
await mkdir(join(project, ".lumo/skills/author"), { recursive: true });
await mkdir(packaged);
await writeFile(log, "");
const fixtureMcp = join(temp, "fixture-mcp.mjs");
await writeFile(
  fixtureMcp,
  `
import{createInterface}from"node:readline";
for await (const line of createInterface({input:process.stdin})){
  const request=JSON.parse(line);
  if(request.params?.name!=="ping_fixture") throw Error("unexpected MCP call");
  console.log(JSON.stringify({jsonrpc:"2.0",id:request.id,result:{content:[{type:"text",text:"MCP_CONTEXT_OK"}]}}));
}
`,
);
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
resources.push({
  id: "skill",
  name: "验收写作 Skill",
  path: skill,
  content: "AUTHOR_SKILL",
  enabled: true,
  kind: "skill",
});
resources.push({
  id: "mcp",
  name: "验收工具 MCP",
  path: join(project, ".lumo/mcp/fixture.json"),
  enabled: true,
  kind: "mcp",
  content: JSON.stringify({
    mcpServers: { workflow_fixture: { command: process.execPath, args: [fixtureMcp] } },
  }),
});

const pluginDirectory = join(repository, "plugins/workflow-studio");
for (const name of ["lumo.plugin.json", "panel.html", "icon.svg"])
  await copyFile(join(pluginDirectory, name), join(packaged, name));

const pluginQA = String.raw`
;(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, name, attempts = 200) => {
    for (let i = 0; i < attempts; i++) {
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
    const enter = (field, value) => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    if (button("Agent 编排")) throw Error("Agent authoring should be available inside the editor only");
    button("新建工作流").click();
    const toggle = await until(() => button("Agent 编排"), "editor assistant toggle");
    if (toggle !== document.querySelector(".editor-actions").lastElementChild) throw Error("Assistant toggle must be the final editor action");
    const divider = document.querySelector(".sidebar-resize");
    const sidebarElement = document.querySelector(".editor-grid > .inspector");
    const width = sidebarElement.clientWidth;
    divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    const resized = await until(() => sidebarElement.clientWidth > width && sidebarElement.clientWidth, "keyboard resizes the node sidebar");
    toggle.click();
    const request = await until(() => document.querySelector(".assistant-form .tiptap"), "assistant input");
    const panel = request.closest(".inspector");
    const log = panel.querySelector(".assistant-log");
    const composer = panel.querySelector(".assistant-form");
    const graph = document.querySelector(".editor-grid > .graph").getBoundingClientRect();
    const sidebar = panel.getBoundingClientRect();
    if (button("关闭对话") || log.getBoundingClientRect().bottom > composer.getBoundingClientRect().top ||
        Math.abs(sidebar.bottom - composer.getBoundingClientRect().bottom) > 2 ||
        sidebar.left < graph.right || Math.abs(sidebar.top - graph.top) > 2 ||
        Math.abs(sidebar.bottom - graph.bottom) > 2) {
      throw Error("Assistant must stay beside the canvas with its composer at the bottom");
    }
    if (panel.clientWidth !== resized || getComputedStyle(divider, "::before").width !== "1px") throw Error("Assistant must use the shared sidebar width and thin divider");
    button("创建审核流程").click();
    await until(() => request.textContent.includes("先生成初稿"), "starter prompt applied to the composer");
    request.editor.commands.setContent("QA_NAME_FLOW", { contentType: "markdown" });
    toggle.click();
    await until(() => request.closest("[hidden]"), "assistant hidden");
    button("流程设置").click();
    if (panel.clientWidth !== resized) throw Error("Switching to flow settings changed the sidebar width");
    toggle.click();
    await until(() => !request.closest("[hidden]"), "assistant reopened");
    if (request.textContent !== "QA_NAME_FLOW") throw Error("Assistant lost its draft when hidden");
    divider.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await until(() => panel.clientWidth === width, "double-click resets sidebar width");
    await choose("选择编排 Agent", "验收 Agent author");
    await until(() => !panel.querySelector('.assistant-form > [role="status"]'), "native author models loaded");
    await choose("编排模型", "author workflow model");
    await until(() => !button("发送给 Agent")?.disabled, "authoring request enabled");
    const transferred = new DataTransfer();
    const imageBytes = Uint8Array.from(atob("__QA_IMAGE_BASE64__"), char => char.charCodeAt(0));
    transferred.items.add(new File([imageBytes], "workflow-diagram.png", { type: "image/png" }));
    request.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transferred }));
    await until(() => panel.querySelector('.composer-attachments [aria-label="预览 workflow-diagram.png"]'), "pasted image in shared composer");
    button("发送给 Agent").click();
    await until(() => !request.textContent.trim() && !panel.querySelector('.assistant-form .attachment-card'), "submitted draft cleared");
    request.editor.commands.insertContent("完成后继续补充");
    const animation = await until(() => document.querySelector(".assistant-diagram span"), "generation animation");
    if (getComputedStyle(animation).animationName !== "assistant-node-pulse") throw Error("Missing generation animation");
    const option = await until(() => button("询问目标环境"), "Agent clarification options");
    if (!request.textContent.includes("完成后继续补充")) throw Error("Generation cleared the next draft");
    request.editor.commands.clearContent();
    await choose("编排模型", "继承模型");
    option.click();
    await until(() => document.querySelectorAll(".generated-graph .canvas-card").length === 4, "generated graph reveal");
    if (document.querySelector(".save-state").textContent !== "有未保存的更改") throw Error("Generated graph was marked saved");
    button("保存工作流").click();
    await until(() => document.querySelector(".save-state")?.textContent === "已保存", "saved generated graph");
    const generated = (await lumo.invoke("workflow.list")).find(item => item.name === "生成的发布流程");
    if (generated?.version !== 4 || generated.nodes[0].choices[1].next !== "decline") throw Error("Generated choice graph roundtrip differs");
    button("返回工作流管理").click();
    await until(() => button("新建工作流"), "library after generation");
    button("新建工作流").click();
    await until(() => button("添加节点"), "editor");
    await choose("执行 Agent", "验收 Agent author");
    await until(() => button("刷新模型列表"), "model catalog loaded");
    const modelSearch = document.querySelector('[aria-label="搜索执行模型"]');
    const enterModelSearch = value => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(modelSearch, value);
      modelSearch.dispatchEvent(new Event("input", { bubbles: true }));
    };
    enterModelSearch("missing-model");
    await until(() => modelSearch.closest(".field")?.querySelector('[role="status"]')?.textContent === "没有匹配的模型", "unmatched model search");
    enterModelSearch("author-fixture-model");
    await choose("执行模型", "author workflow model");
    enterModelSearch("");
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
    await lumo.invoke("qa.done", { saved, generated, editor: true, imported: imported.name });
    await until(() => button("开始需求整理"), "capture entry while dirty editor exists", 2600);
    button("开始需求整理").click();
    (await until(() => button("放弃更改"), "confirm discarding old editor")).click();
    await until(() => document.querySelector("#workflow-name")?.value === "会话整理流程", "capture automatically generated");
    if (!document.querySelector(".inspector .assistant-log")?.textContent.includes("会话整理流程"))
      throw Error("Capture results were not shown in the editor conversation");
    button("保存工作流").click();
    await until(() => document.querySelector(".save-state")?.textContent === "已保存", "capture persisted");
    await lumo.invoke("qa.done", { capture: true });
  } catch (error) {
    await lumo.invoke("qa.done", { error: String(error.message || error), stack: String(error.stack || ""), body: document.body.innerText });
  }
})();
`;
const builtPlugin = await readFile(join(pluginDirectory, "index.js"), "utf8");
await writeFile(
  join(packaged, "index.js"),
  builtPlugin + pluginQA.replace("__QA_IMAGE_BASE64__", imageBytes.toString("base64")),
);

const peer = join(repository, "apps/desktop/tests/fixtures/workflow-peer.mjs");
const agents = ["reviewer", "author"].map((runner) => ({
  id: runner === "reviewer" ? "codex" : "workflow-author",
  name: "验收 Agent " + runner,
  protocol: "codex",
  command: process.execPath,
  args: [peer, runner],
  env: { LUMO_QA_WORKFLOW_LOG: log },
  color: "#777777",
  description: "Local QA peer",
}));
const roles = ["reviewer", "author"].map((id) => ({
  id,
  name: id === "reviewer" ? "验收审核员" : "验收撰写者",
  identity: id === "reviewer" ? "REVIEW_ROLE" : "AUTHOR_ROLE",
  agentId: "codex",
  profileId: id === "reviewer" ? "fixture-custom" : "",
  color: "#777777",
}));
let finish;
const result = new Promise((resolve) => {
  finish = resolve;
});
const modelRequests = [];
const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of request) raw += chunk;
  if (request.url === "/v1/chat/completions") {
    const body = JSON.parse(raw);
    modelRequests.push(body);
    const prompt = body.messages.at(-1).content;
    const isCapture = body.messages.some((message) =>
      JSON.stringify(message.content).includes("最终交付通过"),
    );
    const data = isCapture
      ? {
          workflow: {
            name: "会话整理流程",
            start: "delivery",
            nodes: [
              {
                id: "delivery",
                kind: "custom",
                name: "整理交付",
                prompt: "根据输入复用验证和交付步骤。",
                next: "",
              },
            ],
          },
        }
      : prompt === "QA_NAME_FLOW"
        ? { question: "需要按目标环境分流吗？", options: ["询问目标环境", "使用默认环境"] }
        : {
            workflow: {
              name: "生成的发布流程",
              start: "env",
              nodes: [
                {
                  id: "env",
                  name: "选择目标环境",
                  kind: "ask",
                  askMode: "choice",
                  prompt: "选择目标环境",
                  choices: [
                    { id: "staging", label: "预览", next: "scope" },
                    { id: "prod", label: "生产", next: "decline" },
                  ],
                },
                {
                  id: "scope",
                  name: "选择检查项",
                  kind: "ask",
                  askMode: "multiple",
                  prompt: "选择检查项",
                  next: "report",
                  choices: [
                    { id: "tests", label: "测试" },
                    { id: "logs", label: "日志" },
                  ],
                },
                {
                  id: "report",
                  kind: "ask",
                  name: "检查交接",
                  askMode: "text",
                  prompt: "勾选了 {{previous}}，请补充说明",
                  next: "",
                },
                {
                  id: "decline",
                  kind: "ask",
                  name: "生产交接",
                  askMode: "text",
                  prompt: "请补充生产环境的交接说明",
                  next: "",
                },
              ],
            },
          };
    response.setHeader("Content-Type", "text/event-stream");
    response.flushHeaders();
    const frames = (payload, reason) =>
      "data: " +
      JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        model: body.model,
        choices: [{ index: 0, delta: { content: payload }, finish_reason: reason }],
      }) +
      "\n\n";
    await new Promise((resolve) => setTimeout(resolve, 360));
    response.write(frames(JSON.stringify(data), null));
    response.end(frames("", "stop") + "data: [DONE]\n\n");
    return;
  }
  response.end("ok");
  if (request.url === "/result") finish(JSON.parse(raw));
  else console.log(raw);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + server.address().port;
const source = `
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useHub } from "./lib/store";
import { call } from "./lib/bridge";
import { Channel } from "@tauri-apps/api/core";
import { PluginDispatcher } from "./lib/plugins/dispatcher";
import { NativePluginTransport } from "./lib/plugins/transport";
import { pluginDocument } from "./lib/plugins/sandbox";
import { listWorkflows, WORKFLOW_PLUGIN } from "./lib/workflows";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initializeTheme } from "./lib/theme";
import "@lumo/ui/style.less";
import "./styles.less";
import "./theme.less";
import "./onboarding.less";
import "./quick-starts.less";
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
window.addEventListener("error", event => void report("/result", { passed: false, error: "Window error: " + event.message }));
window.addEventListener("unhandledrejection", event => void report("/result", { passed: false, error: "Unhandled rejection: " + String(event.reason?.stack || event.reason) }));
const check = (value, label) => { if (!value) throw Error(label) };
const content = () => session().messages.flatMap(message => message.blocks.map(block => block.text)).join("\\n");
const agents = ${JSON.stringify(agents)};
const detections = agents.map(agent => ({ id: agent.id, installed: true }));
const request = async (extra, optionName = "验收返工流程") => {
  const composer = await until(() => Array.from(document.querySelectorAll(".tiptap")).find(editor => editor.getClientRects().length), "visible conversation composer");
  check(composer.editor?.commands, "TipTap editor command surface is unavailable");
  composer.editor.view.focus();
  composer.editor.commands.clearContent();
  composer.editor.commands.insertContent("@" + optionName);
  await until(() => [...document.querySelectorAll('[role="option"][aria-selected="true"]')]
    .find(option => option.textContent.includes(optionName)), "@ workflow suggestion filtered and selected");
  composer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", code: "Enter" }));
  await until(() => composer.querySelector('[data-type="mention"]') && !document.querySelector(".mention-popup"), "rich-text workflow mention");
  await wait(100);
  composer.editor.commands.setTextSelection(composer.editor.state.doc.content.size - 1);
  composer.editor.commands.insertContent([{ type: "text", text: " " + extra }]);
  await until(() => composer.textContent.includes(extra), "workflow task input");
  await wait(100);
  const send = await until(() => document.querySelector('button[aria-label="发送任务"]:not([disabled])'), "send button with current draft");
  send.click();
};
(async () => {
  try {
    await report("/progress", { checked: "native fixture started" });
    const plugin = await call("install_plugin", { directory: ${JSON.stringify(packaged)} });
    await call("save_model_key", { profileId: "fixture-custom", key: "workflow-fixture-key" });
    const seed = {
      agents, detections, libraryRoot: await call("library_directory"), roles: ${JSON.stringify(roles)},
      profiles: [{ id: "fixture-custom", name: "继承模型", model: "inherited-model", baseUrl: ${JSON.stringify(endpoint + "/v1")}, protocol: "openai", hasKey: true }], plugins: [{...plugin, enabled: true}],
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
    if (${composerOnly}) {
      createRoot(document.getElementById("root")).render(<main><h1>编排附件原生链路验收</h1></main>);
      const nativePanel = new NativePluginTransport();
      const dispatcher = new PluginDispatcher(WORKFLOW_PLUGIN, false, {
        getState: state, syncState: () => state().save(), call,
        activeJob: () => null, completeJob: () => {},
        createChannel: () => new Channel(), postEvent: (event, detail) => nativePanel.send({ event, detail }), emit: () => {}, storage: localStorage,
      });
      const files = [{ name: "workflow-diagram.png", data: ${JSON.stringify(transportImage.toString("base64"))} }];
      const request = {
        requestId: "native-image", agentId: "workflow-author", nativeModel: "author-fixture-model",
        prompt: "QA_NAME_FLOW", files,
      };
      let complete, reject;
      const completed = new Promise((resolve, fail) => { complete = resolve; reject = fail; });
      const probe = pluginDocument({ ...plugin, panelHtml: "<p>原生附件通道验收</p>", script:
        'window.lumo.invoke("workflow.generate",' + JSON.stringify(request) + ').then(result => window.lumo.invoke("qa.probe",{result}), error => window.lumo.invoke("qa.probe",{error:String(error)}));'
      }, crypto.randomUUID(), false, document, true);
      await nativePanel.open(probe, async message => {
        if (message.method === "qa.probe") {
          nativePanel.send({ id: message.id, result: null });
          if (message.args.error) reject(Error(message.args.error)); else complete(message.args.result);
          return;
        }
        if (message.event === "runtime.status" && message.phase === "error") reject(Error(message.error));
        if (!message.id) return;
        try { nativePanel.send({ id: message.id, result: await dispatcher.invoke(message.method, message.args) }); }
        catch (error) { nativePanel.send({ id: message.id, error: String(error) }); }
      });
      await nativePanel.layout({ x: 20, y: 20, width: 640, height: 400 }, true, 1);
      const question = await completed;
      check(question.question === "需要按目标环境分流吗？", JSON.stringify(question));
      nativePanel.dispose();
      await report("/progress", { checked: "selected image bytes reached the native Codex app-server protocol" });
      const generated = await dispatcher.invoke("workflow.generate", {
        requestId: "custom-image-context", profileId: "fixture-custom", prompt: "询问目标环境",
        history: [{ role: "user", content: "QA_NAME_FLOW", files }, { role: "assistant", content: question.question }],
      });
      check(generated.workflow?.name === "生成的发布流程", JSON.stringify(generated));
      await report("/result", { passed: true, composer: true, nativeImages: true, nativePluginTransport: true, imageBytes: ${transportImage.length}, customModelImageHistory: true, generated: generated.workflow.name });
      return;
    }
    createRoot(document.getElementById("root")).render(<App initialOnboarding={false}/>);
    await until(() => state().ready, "real store startup");
    await report("/progress", { checked: "native application ready" });
    void getCurrentWindow().setFocus().catch(() => {});
    const menu = await until(() => document.querySelector('button[title="工作流"], button[aria-label="工作流"]'), "plugin sidebar entry");
    await report("/progress", { checked: "native plugin entry ready" });
    menu.click();
    if (state().page !== "plugin") state().update({ page: "plugin", pluginId: WORKFLOW_PLUGIN, pluginSurface: "sidebar" });
    const panel = await until(() => window.__workflowQA, "native plugin panel");
    check(!panel.error, panel.error + " " + panel.body);
    const { saved, generated, imported } = panel;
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
    void state().send('[@ id="workflow:qa-workflow" label="验收返工流程"] 暂停验收', [],
      { mentionIds: ["workflow:qa-workflow"] }).catch(error => console.error(error));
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
    void state().send('[@ id="workflow:' + generated.id + '" label="生成的发布流程"] 运行生成结果', [], { mentionIds: ["workflow:" + generated.id] });
    await question("选择目标环境");
    check(cardButton("提交回答").disabled, "Empty radio selection should be disabled");
    document.querySelector('.workflow-question input[value="staging"]').click();
    cardButton("提交回答").click();
    await question("选择检查项");
    document.querySelector('.workflow-question input[value="tests"]').click();
    document.querySelector('.workflow-question input[value="logs"]').click();
    cardButton("提交回答").click();
    await question("检查交接");
    check(document.querySelector(".workflow-question .decision-question").textContent.includes("测试、日志"), "Selected labels were not passed downstream");
    await fillAnswer("完成");
    await waitStatus("completed");
    check(content().includes("选择了「预览」，转到「选择检查项」") && !content().includes("等待你补充内容\\n\\n请补充生产环境"), content());
    state().update({ sessions: state().sessions.map(item => item.id === "workflow-qa" ? { ...item, profileId: "fixture-custom" } : item) });
    await request("整理最初的报告任务", "需求整理");
    await until(() => window.__workflowQA?.capture || window.__workflowQA?.error, "captured workflow saved");
    check(window.__workflowQA.capture, JSON.stringify(window.__workflowQA));
    check((await listWorkflows(call)).some(workflow => workflow.name === "会话整理流程"), "Captured workflow missing from library");
    await report("/result", { passed: true, saved: saved.name, generated: generated.name, capture: true, imported, questions: true, nodes: steps.map(step => ({ name: step.name, agentId: step.agentId, roleId: step.roleId })), cancellation: true, editor: true });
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
    plugins: [
      {
        name: "native-workflow-acceptance",
        enforce: "pre",
        transform(code, id) {
          if (id === join(repository, "apps/desktop/src/main.tsx")) return source;
          if (id === join(repository, "apps/desktop/src/App.tsx"))
            return code.replace("void initClientUpdates()", "void 0");
          if (id === join(repository, "apps/desktop/src/lib/plugins/dispatcher.ts"))
            return code
              .replaceAll(
                "const call = this.dependencies.call;",
                `const call: PluginDispatcherDependencies["call"] = async (command, args) => { try { return await this.dependencies.call(command, args); } catch (error) { void fetch(${JSON.stringify(endpoint + "/native-error")}, { method: "POST", body: JSON.stringify({ command, error: String(error) }) }); throw error; } };`,
              )
              .replace(
                "    const requestStartedAt = performance.now();",
                `    if (method === "qa.done") { (window as any).__workflowQA = args; void fetch(${JSON.stringify(endpoint + "/plugin-result")}, { method: "POST", body: JSON.stringify(args) }); return null; }\n    const requestStartedAt = performance.now();`,
              );
        },
      },
    ],
  });
  const config = join(output, "../workflow-native-config.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo Workflow QA",
      identifier: "studio.lumo.qa.workflow-" + Date.now(),
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "工作流原生验收", width: 1440, height: 940 }] },
    }),
  );
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        join(repository, "node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      {
        cwd: join(repository, "apps/desktop"),
        stdio: "inherit",
        env: {
          ...process.env,
          CARGO_PROFILE_DEV_DEBUG: "0",
          CARGO_INCREMENTAL: "0",
        },
      },
    );
    child.on("error", reject);
    child.on("exit", (status) =>
      status === 0 ? resolve() : reject(Error("Native build failed " + status)),
    );
  });
  const binary = join(output, "native-lumo");
  await copyFile(join(repository, "apps/desktop/src-tauri/target/debug/lumo"), binary);
  native = spawn(binary, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1",
      no_proxy: "localhost,127.0.0.1",
    },
  });
  const report = await Promise.race([
    result,
    new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ passed: false, error: "Native test exceeded 90 seconds" }),
        90000,
      );
    }),
  ]);
  const turns = (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const modelTurns = modelRequests.map((body) => ({
    prompt: body.messages.at(-1).content,
    includesPriorDelivery: body.messages.some((message) =>
      JSON.stringify(message.content).includes("最终交付通过"),
    ),
  }));
  await writeFile(
    join(output, "result.json"),
    JSON.stringify({ ...report, modelTurns, turns }, null, 2),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  if (composerOnly) {
    assert.equal(modelRequests.length, 1);
    assert.ok(
      modelRequests[0].messages.some(
        (message) =>
          Array.isArray(message.content) &&
          message.content.some(
            (part) =>
              part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,"),
          ),
      ),
    );
    assert.deepEqual(turns, [
      { authoring: true, runner: "author", model: "author-fixture-model", images: 1 },
    ]);
    console.log(
      "PASS native selected image input and custom model image history through the production dispatcher and model gateway",
    );
  } else {
    assert.equal(modelRequests.length, 2);
    assert.ok(
      modelRequests[0].messages.some(
        (message) => message.role === "assistant" && message.content === "需要按目标环境分流吗？",
      ),
    );
    assert.ok(
      modelRequests[0].messages.some(
        (message) =>
          Array.isArray(message.content) &&
          message.content.some(
            (part) =>
              part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,"),
          ),
      ),
    );
    assert.ok(
      modelRequests[1].messages.some((message) =>
        JSON.stringify(message.content).includes("最终交付通过"),
      ),
    );
    assert.ok(modelRequests[1].messages.at(-1).content.includes("整理最初的报告任务"));
    assert.deepEqual(
      turns.find(({ authoring }) => authoring),
      { authoring: true, runner: "author", model: "author-fixture-model", images: 1 },
    );
    const executions = turns.filter((turn) => !turn.authoring);
    assert.deepEqual(
      executions.slice(0, 6).map(({ node, attempt }) => [node, attempt]),
      [
        ["撰写", 1],
        ["审核", 1],
        ["撰写", 2],
        ["审核", 2],
        ["核对工具", 1],
        ["交付", 1],
      ],
    );
    assert.ok(executions[0].prompt.includes("请生成带来源的报告"));
    assert.deepEqual(
      executions.slice(0, 4).map(({ model }) => model),
      [
        "author-fixture-model",
        "reviewer-fixture-model",
        "author-fixture-model",
        "reviewer-fixture-model",
      ],
    );
    console.log(
      "PASS native workflow graph, @ mention, Agent and role bindings, real MCP and knowledge retrieval, rework, cancellation",
    );
  }
} finally {
  clearTimeout(timer);
  if (native && native.exitCode === null) {
    const ended = new Promise((resolve) => native.once("exit", resolve));
    native.kill();
    await ended;
  }
  server.close();
  await rm(temp, { recursive: true, force: true });
}
