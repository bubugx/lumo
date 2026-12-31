import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const qaRoot = resolve(process.env.LUMO_COLLABORATION_QA_OUTPUT || "work/deploy");
const output = join(qaRoot, "collaboration-ui");
const screenshots = join(qaRoot, "screenshots");
await mkdir(screenshots, { recursive: true });
const roles = ["产品战略负责人", "界面质量工程师", "架构设计负责人"].map((name, i) => ({
  id: "r" + i,
  name,
  agentId: "qa",
  profileId: "",
  identity: "测试角色",
  color: "#777",
}));
const task = (id, roleId, status, dependsOn = [], handoffFrom = []) => ({
  id,
  roleId,
  status,
  dependsOn,
  handoffFrom,
  title: "验证定时任务权限、并发与恢复流程，检查全部交付证据",
  instruction: "验收任务",
  phase: "work",
  access: "read",
  paths: [],
});
const tasks = [
  task("a", "r0", "completed"),
  task("b", "r1", "completed", ["a"], ["a"]),
  task("c", "r2", "completed", ["b"], ["b"]),
];
const timeline = tasks
  .flatMap((task, i) => [
    {
      ...task,
      id: "p" + i,
      taskId: task.id,
      at: 1000 + i * 2000,
      status: "pending",
    },
    {
      ...task,
      id: "s" + i,
      taskId: task.id,
      at: 2000 + i * 2000,
      status: "running",
    },
    {
      ...task,
      id: "e" + i,
      taskId: task.id,
      at: 3000 + i * 2000,
      status: "completed",
    },
  ])
  .sort((a, b) => a.at - b.at);
const sessions = [
  {
    id: "a",
    name: "项目甲会话",
    workspaceId: "wa",
    agentId: "qa",
    mode: "single",
    roleIds: [],
    profileId: "",
    nativeIds: {},
    messages: [
      {
        id: "image",
        role: "user",
        name: "你",
        time: 1,
        blocks: [{ id: "empty", type: "text", text: " " }],
        attachments: [
          {
            id: "img",
            name: "截图.png",
            path: "/tmp/shot.png",
            mime: "image/png",
            size: 1,
            preview:
              "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
          },
        ],
      },
    ],
    status: "idle",
    created: 1,
  },
  {
    id: "b",
    name: "项目乙会话",
    workspaceId: "wb",
    agentId: "qa",
    mode: "single",
    roleIds: [],
    profileId: "",
    nativeIds: {},
    messages: [],
    status: "idle",
    created: 2,
  },
  {
    id: "team",
    name: "协作图谱验收",
    workspaceId: "wa",
    agentId: "qa",
    mode: "team",
    roleIds: roles.map((r) => r.id),
    profileId: "",
    nativeIds: {},
    messages: [],
    status: "idle",
    created: 3,
    teamRun: {
      id: "run",
      userMessageId: "u",
      coordinatorId: "r0",
      status: "complete",
      tasks,
      timeline,
    },
  },
];
const memory = {
  settings: {
    enabled: true,
    recallEnabled: true,
    compactHistory: true,
    recallBudget: 900,
    retentionDays: 90,
    extractionProfileId: "",
  },
  facts: [],
  turns: [
    {
      id: "t",
      sessionId: "a",
      messageId: "image",
      scope: "wa",
      project: "项目甲",
      userText:
        "修复移动端历史消息" +
        "根据目前的每个功能点实现和规划，请 @产品战略负责人 进行深度分析，看看哪些功能设计不够合理需要重新设计。".repeat(
          20,
        ),
      assistantText: "完成历史分页与缓存验证",
      tools: "[]",
      status: "succeeded",
      createdAt: 1000,
      analyzed: false,
      detail: "",
    },
  ],
  edges: [],
  projects: [{ id: "wa", name: "项目甲", turns: 1 }],
  total: 0,
  sceneTotal: 1,
  page: 0,
  stats: {
    active: 0,
    candidates: 0,
    turns: 1,
    pinned: 0,
    vectors: 0,
    errors: 0,
    recallTokens: 0,
    sourceTokens: 0,
    recalls: 0,
  },
};
const entry = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{MemorySettings}from'./components/MemorySettings';import{DevicesSettings}from'./components/DevicesSettings';import{ResourceForm}from'./components/ResourceForm';import{useHub}from'./lib/store';import{useToolDock}from'./lib/tool-dock';import{desktopRemote}from'./lib/remote';import{useRemotePairings}from'./lib/remote-pairings';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';
import '@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');
const root=createRoot(document.getElementById('root'));
useHub.setState({ready:true,init:async()=>{},agents:[{id:'qa',name:'验收执行器',protocol:'codex',command:'qa',args:[],description:'',color:'#777'}],detections:[{id:'qa',installed:true}],roles:${JSON.stringify(roles)},resources:[],plugins:[],profiles:[],workspaces:[{id:'wa',name:'项目甲',path:'/tmp/qa-a'},{id:'wb',name:'项目乙',path:'/tmp/qa-b'}],sessions:${JSON.stringify(sessions)},activeSession:'a',activeWorkspace:'wa',petEnabled:false,sidebarCollapsed:false,tool:'browser'});
window.__qa={hub:useHub,dock:useToolDock,pairings:useRemotePairings,computer:desktopRemote,render(view){root.render(view==='app'?<App initialOnboarding={false}/>:<main style={{height:'100%',overflow:'auto',padding:32}}>{view==='memory'?<MemorySettings/>:view==='devices'?<DevicesSettings/>:<ResourceForm kind="rule" onSave={async()=>{}} onCancel={()=>{}}/>}</main>);}};window.__qa.render('app');`;
const bridge = `export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=()=>'';export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;const data=${JSON.stringify(memory)};window.__calls=[];const storage=window.__deviceStorage=new Map();const pairings=window.__pairingFixtures=new Map();export async function call(command,args={}){window.__calls.push({command,args});if(command==='memory_overview')return structuredClone(data);if(command==='memory_detail')return {kind:'turn',turn:data.turns[0]};if(command==='memory_configure'){data.settings=args.settings;return args.settings;}if(command==='remote_access_status'||command==='remote_access_open_for_pairing')return null;if(command==='control_mcp_status')return {clients:[],pending:[],grants:[],audit:[],availableScopes:[]};if(command==='remote_access_open')return {id:crypto.randomUUID(),accepting:true};if(command==='remote_pair')return {room:crypto.randomUUID(),desktopToken:'q'.repeat(40),mobileToken:'m'.repeat(40),expires:0};if(command==='remote_credentials'){if(args.clear)pairings.delete(args.channel);else if(args.value)pairings.set(args.channel,args.value);return pairings.get(args.channel)??null;}if(command==='device_controller_storage'){if(args.action==='write')storage.set(args.key,args.value);return storage.get(args.key)??null;}if(command==='remote_set_screen_permission'){const pairing=pairings.get(args.channel);if(pairing?.room!==args.room)throw Error('wrong pairing');return pairing.scope=args.enabled?'collaboration_screen':'collaboration';}if(command==='workspace_directory')return '/tmp';if(command==='project_apps')return [];if(command==='git_changes')return {files:[],branch:''};if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command)||command==='git_file_original')return ''; if(command==='load_state')return null;if(command==='terminal_list')return [];if(['save_state','remote_connect','remote_disconnect','remote_send','remote_revoke'].includes(command))return;return [];}`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "collaboration-fixture",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
      },
      load(id) {
        if (id === "\0qa-bridge") return bridge + "\nexport { call as callWithProgress };";
        if (id === "\0qa-events")
          return "export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=async()=>{};";
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return entry;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = resolve(output, "." + decodeURIComponent((req.url || "/").split("?")[0]));
    assert(path === output || path.startsWith(output + "/"));
    const file = path === output ? join(output, "index.html") : path;
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "application/javascript",
        ".css": "text/css",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" }),
  page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 1000 } }),
  errors = [],
  checks = [];
page.on("pageerror", (e) => errors.push(e.message));
const render = async (view) => page.evaluate((view) => window.__qa.render(view), view);
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator("#message-image").waitFor();
  assert.equal(await page.locator("#message-image .markdown").count(), 0);
  checks.push("image_only_without_empty_bubble");
  await page.getByRole("button", { name: "项目：项目甲", exact: true }).click();
  await page.getByRole("button", { name: "更换项目…", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  checks.push("project_name_opens_same_menu");
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    hub.update({
      sessions: hub.sessions.map((s) =>
        s.id === "a"
          ? {
              ...s,
              status: "thinking",
              queuedMessages: ["第一项", "第二项", "第三项"].map((text, i) => ({
                id: "q" + i,
                role: "user",
                name: "你",
                time: i,
                blocks: [{ id: "qt" + i, type: "text", text }],
                attachments:
                  i === 0
                    ? [
                        {
                          id: "qa-file",
                          name: "验收附件.txt",
                          path: "/tmp/qa-file",
                          mime: "text/plain",
                          size: 1,
                        },
                      ]
                    : [],
              })),
            }
          : s,
      ),
    });
  });
  const rows = page.getByRole("article", { name: "待执行消息" });
  await rows.first().waitFor();
  await rows.nth(2).dragTo(rows.nth(0));
  await page.waitForFunction(
    () =>
      window.__qa.hub
        .getState()
        .sessions.find((s) => s.id === "a")
        .queuedMessages.map((m) => m.id)
        .join(",") === "q2,q0,q1",
  );
  const firstTask = page.getByRole("article", { name: "待执行消息" }).filter({ hasText: "第一项" });
  await firstTask.getByRole("button", { name: "编辑任务", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions.find((s) => s.id === "a").queuedMessages.length === 2,
  );
  await page.locator(".tiptap").getByText("第一项", { exact: true }).waitFor();
  await page.locator('.composer-attachments .attachment-card[title="验收附件.txt"]').waitFor();
  assert.equal(await page.locator(".queue-tray textarea").count(), 0);
  await page.screenshot({ path: join(screenshots, "queue-edit-restored-composer.png") });
  checks.push("queue_drag_persisted_and_edit_restores_text_and_attachment");
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    hub.update({
      sessions: hub.sessions.map((s) =>
        s.id === "a" ? { ...s, status: "idle", queuedMessages: [] } : s,
      ),
    });
    window.dispatchEvent(new CustomEvent("lumo:compose", { detail: "" }));
  });
  await page.evaluate(() => {
    const q = window.__qa;
    q.dock.getState().open("files", {
      sessionId: "a",
      cwd: "/tmp/qa-a",
      path: "/tmp/qa-a/test.txt",
    });
    q.hub.getState().update({ tool: "files" });
  });
  await page.waitForTimeout(200);
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ activeSession: "b", activeWorkspace: "wb" }),
  );
  await page.waitForTimeout(200);
  assert.equal(
    await page.evaluate(() => {
      const d = window.__qa.dock.getState();
      return d.tabs.find((t) => t.id === d.activeId)?.sessionId;
    }),
    "b",
  );
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().tool), "browser");
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ activeSession: "a", activeWorkspace: "wa" }),
  );
  await page.waitForTimeout(200);
  assert.equal(
    await page.evaluate(() => {
      const d = window.__qa.dock.getState();
      return d.tabs.find((t) => t.id === d.activeId)?.path;
    }),
    "/tmp/qa-a/test.txt",
  );
  checks.push("viewer_context_restores_per_conversation");
  await page.getByRole("button", { name: "项目乙", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "从列表移除项目", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().workspaces.find((w) => w.id === "wb")?.hidden,
  );
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().workspaces.find((w) => w.id === "wb")?.path,
    ),
    "/tmp/qa-b",
  );
  assert.equal(await page.getByRole("button", { name: "项目乙会话", exact: true }).count(), 1);
  checks.push("remove_project_preserves_session_and_directory");
  await render("memory");
  await page.getByRole("button", { name: "记忆列表", exact: true }).click();
  await page.locator(".memory-list button").waitFor();
  await page.locator(".memory-list button").click();
  await page.getByRole("complementary", { name: "记忆详情" }).waitFor();
  assert((await page.locator(".memory-detail").innerText()).includes("完成历史分页"));
  checks.push("scene_only_memory_list_and_details");
  for (const width of [1200, 700, 480]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await page.locator(".memory-list").evaluate((el) => ({
      width: el.clientWidth,
      scroll: el.scrollWidth,
      cards: [...el.querySelectorAll("button")].map((b) => ({
        width: b.clientWidth,
        scroll: b.scrollWidth,
        text: b.querySelector("strong").getBoundingClientRect().height,
      })),
    }));
    assert(bounds.scroll <= bounds.width + 1, JSON.stringify(bounds));
    assert(
      bounds.cards.every((b) => b.scroll <= b.width + 1 && b.text < 50),
      JSON.stringify(bounds),
    );
  }
  await page.screenshot({
    path: join(screenshots, "memory-list-long-text.png"),
  });
  await page.setViewportSize({ width: 1500, height: 1000 });
  checks.push("long_memory_text_stays_inside_card_at_all_widths");
  await page.getByRole("button", { name: "记忆设置", exact: true }).click();
  await page.getByRole("dialog").evaluate(async (dialog) => {
    await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
  });
  const aligned = await page
    .locator(".memory-toggle")
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        style.flexDirection === "row" &&
        style.textAlign === "left" &&
        el.querySelector("span").getBoundingClientRect().width > 300 &&
        el.querySelector("input").getBoundingClientRect().width < 25
      );
    });
  assert(aligned);
  await page.setViewportSize({ width: 1000, height: 560 });
  const footer = page.locator(".modal-footer");
  await footer.waitFor();
  const beforeFooter = await footer.boundingBox();
  await page
    .locator(".modal-form > .modal-body")
    .evaluate((el) => (el.scrollTop = el.scrollHeight));
  const afterFooter = await footer.boundingBox();
  assert(Math.abs(afterFooter.y - beforeFooter.y) < 1, "modal footer must remain fixed");
  assert(afterFooter.y + afterFooter.height <= 560, "modal footer must stay inside window");
  checks.push("long_modal_body_scrolls_with_fixed_footer");
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.screenshot({
    path: join(screenshots, "memory-settings-aligned.png"),
  });
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  checks.push("memory_form_left_alignment");
  await page.getByRole("button", { name: "关闭记忆详情" }).click();
  await page.getByRole("button", { name: "关系图谱", exact: true }).click();
  const canvas = page.locator(".graph-canvas-viewport");
  await canvas.waitFor();
  const before = await page.locator(".graph-canvas-content").evaluate((el) => el.style.transform);
  await canvas.hover();
  await page.mouse.wheel(0, -180);
  await page.waitForTimeout(100);
  assert.notEqual(
    await page.locator(".graph-canvas-content").evaluate((el) => el.style.transform),
    before,
  );
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 20, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + box.height - 80, { steps: 8 });
  await page.mouse.up();
  checks.push("memory_graph_pan_and_zoom");
  await render("rule");
  await page.getByRole("combobox", { name: "规则应用方式" }).click();
  await page.getByRole("option", { name: "特定场景" }).click();
  assert.equal(
    await page.getByRole("combobox", { name: "规则应用方式" }).evaluate((el) => el.tagName),
    "BUTTON",
  );
  await page.getByRole("group", { name: "适用场景" }).waitFor();
  checks.push("rules_use_shared_dropdown");
  await render("devices");
  const mobileTab = page.getByRole("tab", { name: "移动端连接", exact: true });
  const computerTab = page.getByRole("tab", { name: "电脑连接与协作", exact: true });
  await page.getByText("还没有配对手机", { exact: true }).waitFor();
  assert.equal(await mobileTab.getAttribute("aria-selected"), "true");
  const topTabs = page.getByRole("tablist", { name: "设备与协作", exact: true });
  assert.deepEqual(await topTabs.getByRole("tab").allTextContents(), [
    "移动端连接",
    "电脑连接与协作",
  ]);
  assert.equal(await topTabs.evaluate((node) => getComputedStyle(node).borderRadius), "10px");
  await mobileTab.focus();
  await page.keyboard.press("ArrowRight");
  await page.getByText("还没有添加电脑", { exact: true }).waitFor();
  assert.equal(await computerTab.getAttribute("aria-selected"), "true");
  const connectionList = page.getByRole("tab", { name: "电脑配对", exact: true });
  const collaborationTab = page.getByRole("tab", { name: "协作任务", exact: true });
  const connectionPanel = page.getByRole("tabpanel", { name: "电脑配对", exact: true });
  const accessSwitch = page.getByRole("switch", { name: "允许远程协作" });
  const accessGuide = page.getByRole("button", { name: "前往开启远程接入", exact: true });
  await connectionPanel.getByRole("heading", { name: "已授权访问这台电脑", exact: true }).waitFor();
  await connectionPanel.getByRole("heading", { name: "已添加电脑", exact: true }).waitFor();
  assert.equal(await accessGuide.count(), 0);
  assert.equal(await accessSwitch.getAttribute("aria-checked"), "false");
  await connectionList.waitFor();
  assert.equal(await connectionList.getAttribute("aria-selected"), "true");
  assert.equal(await page.locator(".device-list").count(), 0);
  assert.equal(await page.getByText("我的电脑", { exact: true }).count(), 0);
  const addButton = page.getByRole("button", { name: "添加电脑", exact: true });
  const computerTabs = page.getByRole("tablist", { name: "电脑连接与协作", exact: true });
  const addButtonOnTabBar = await addButton.evaluate((button) => {
    const tabList = button.previousElementSibling;
    if (tabList?.getAttribute("role") !== "tablist") return false;
    const tabs = tabList.getBoundingClientRect();
    const action = button.getBoundingClientRect();
    return action.left > tabs.right && action.top >= tabs.top && action.bottom <= tabs.bottom;
  });
  assert(addButtonOnTabBar);
  assert.equal(
    await computerTabs.getByRole("button", { name: "添加电脑", exact: true }).count(),
    0,
  );
  await addButton.click();
  const addComputer = page.getByRole("dialog", { name: "添加电脑" });
  await addComputer.waitFor();
  await page.keyboard.press("Escape");
  await addComputer.waitFor({ state: "hidden" });
  await connectionList.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await collaborationTab.getAttribute("aria-selected"), "true");
  await page.getByText("暂无可分派任务的电脑", { exact: true }).waitFor();
  const emptyStateAligned = await page.locator(".device-empty-state").evaluate((element) => {
    const icon = element.querySelector(".lumo-empty-art").getBoundingClientRect();
    const title = element.querySelector(".lumo-empty-title").getBoundingClientRect();
    const description = element.querySelector(".lumo-empty-description").getBoundingClientRect();
    return (
      icon.right < title.left &&
      title.left === description.left &&
      Math.abs(icon.top + icon.height / 2 - (title.top + description.bottom) / 2) < 2
    );
  });
  assert(emptyStateAligned);
  await addButton.press("Enter");
  await addComputer.waitFor();
  await page.keyboard.press("Escape");
  await addComputer.waitFor({ state: "hidden" });
  assert.equal(await connectionList.getAttribute("aria-selected"), "true");
  await page.locator(".device-add-computer:focus").waitFor();
  await mobileTab.click();
  const pairingButton = page.getByRole("button", { name: "生成手机二维码", exact: true });
  assert.equal(await pairingButton.count(), 1);
  assert.equal(await accessGuide.count(), 0);
  assert.equal(await accessSwitch.getAttribute("aria-checked"), "false");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const qrModal = page.getByRole("dialog", { name: "手机配对二维码" });
  const pairingHintCentered = async (modal) => {
    const hint = modal.getByText("邀请在 5 分钟内有效。请仅在信任的设备之间分享。");
    assert.equal(await hint.evaluate((node) => getComputedStyle(node).textAlign), "center");
  };
  const approvePairing = async (modal, name) => {
    const pairing = await page.evaluate((name) => {
      const host = window.__qa.pairings
        .getState()
        .hosts.find(
          ({ channel, useRemote }) =>
            channel.includes(":") &&
            useRemote.getState().config &&
            !useRemote.getState().config.trusted,
        );
      host.useRemote.setState({ pending: true, peer: name, status: "connected" });
      return { channel: host.channel, room: host.useRemote.getState().config.room };
    }, name);
    await modal.getByRole("button", { name: "允许连接", exact: true }).click();
    await modal.getByText(`已与「${name}」配对。`, { exact: true }).waitFor();
    await modal.getByRole("button", { name: "完成", exact: true }).click();
    await modal.waitFor({ state: "hidden" });
    return pairing;
  };
  await pairingButton.click();
  await qrModal.getByAltText("手机专属配对二维码").waitFor();
  await pairingHintCentered(qrModal);
  assert.equal(await page.getByRole("switch").count(), 0);
  await page.screenshot({
    path: join(screenshots, "mobile-pairing-qr.png"),
    animations: "disabled",
  });
  const firstMobile = await approvePairing(qrModal, "我的 iPhone");
  await pairingButton.click();
  await qrModal.getByAltText("手机专属配对二维码").waitFor();
  const secondMobile = await approvePairing(qrModal, "Android 手机");
  await page.getByRole("button", { name: "更多操作：Android 手机" }).click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const rename = page.getByRole("dialog", { name: "重命名手机" });
  await rename.getByRole("textbox", { name: "手机名称" }).fill("备用 Android");
  await rename.getByRole("button", { name: "保存名称" }).click();
  await rename.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(
      (channel) => window.__pairingFixtures.get(channel).peerName,
      secondMobile.channel,
    ),
    "备用 Android",
  );
  await pairingButton.click();
  await qrModal.getByAltText("手机专属配对二维码").waitFor();
  await page.keyboard.press("Escape");
  await qrModal.waitFor({ state: "hidden" });
  assert.notEqual(firstMobile.channel, secondMobile.channel);
  assert.notEqual(firstMobile.room, secondMobile.room);
  const firstRow = page.getByRole("article", { name: "我的 iPhone" });
  const secondRow = page.getByRole("article", { name: "备用 Android" });
  await firstRow.getByText("已连接", { exact: true }).waitFor();
  await secondRow.getByText("已连接", { exact: true }).waitFor();
  assert.equal(await accessSwitch.count(), 1);
  assert.equal(await page.getByRole("button", { name: "检查桌面权限", exact: true }).count(), 0);
  const pairedActionsAligned = async (row) => {
    const disconnect = await row.getByRole("button", { name: "断开本次连接" }).boundingBox();
    const revoke = await row.getByRole("button", { name: "永久解除配对" }).boundingBox();
    assert(disconnect.x + disconnect.width <= revoke.x && Math.abs(disconnect.y - revoke.y) < 1);
  };
  await pairedActionsAligned(firstRow);
  await page.setViewportSize({ width: 550, height: 920 });
  await pairedActionsAligned(firstRow);
  assert(await firstRow.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await page.setViewportSize({ width: 1500, height: 1000 });
  await firstRow.getByRole("button", { name: "断开本次连接" }).click();
  await firstRow.getByText("未连接", { exact: true }).waitFor();
  await secondRow.getByText("已连接", { exact: true }).waitFor();
  const lastCall = (command) =>
    page.evaluate(
      (name) => window.__calls.findLast((item) => item.command === name)?.args,
      command,
    );
  assert.equal((await lastCall("remote_disconnect")).channel, firstMobile.channel);
  const phoneControl = secondRow.getByRole("switch", { name: "允许控屏", exact: true });
  const firstPhoneControl = firstRow.getByRole("switch", { name: "允许控屏", exact: true });
  assert.equal(await phoneControl.getAttribute("aria-checked"), "false");
  await phoneControl.press("Space");
  const permission = page.getByRole("dialog", { name: "允许控屏" });
  await permission.getByText(/备用 Android/).waitFor();
  await permission.getByRole("button", { name: "取消" }).click();
  assert.equal(await lastCall("remote_set_screen_permission"), undefined);
  assert.equal(await phoneControl.getAttribute("aria-checked"), "false");
  await phoneControl.click();
  await permission.getByRole("button", { name: "允许控屏" }).click();
  await secondRow.getByRole("switch", { name: "允许控屏", checked: true }).waitFor();
  assert.equal((await lastCall("remote_set_screen_permission")).channel, secondMobile.channel);
  assert.equal(await firstPhoneControl.getAttribute("aria-checked"), "false");
  await page.screenshot({
    path: join(screenshots, "mobile-paired-devices.png"),
    animations: "disabled",
  });
  await phoneControl.click();
  await secondRow.getByRole("switch", { name: "允许控屏", checked: false }).waitFor();
  assert.equal((await lastCall("remote_set_screen_permission")).enabled, false);
  await firstRow.getByRole("button", { name: "永久解除配对" }).click();
  const revoke = page.getByRole("dialog", { name: "永久解除配对" });
  await revoke.getByText(/我的 iPhone/).waitFor();
  await revoke.getByRole("button", { name: "永久解除配对" }).click();
  await firstRow.waitFor({ state: "hidden" });
  await secondRow.getByText("已连接", { exact: true }).waitFor();
  assert.equal((await lastCall("remote_revoke")).room, firstMobile.room);
  assert(
    await page.evaluate((channel) => window.__pairingFixtures.has(channel), secondMobile.channel),
  );
  await computerTab.click();
  await page.getByRole("button", { name: "生成配对串", exact: true }).click();
  const desktopModal = page.getByRole("dialog", { name: "这台电脑的配对串" });
  const code = desktopModal.getByRole("textbox", { name: "这台电脑的配对串" });
  await code.waitFor();
  await pairingHintCentered(desktopModal);
  await desktopModal.getByRole("button", { name: "复制配对串", exact: true }).click();
  await desktopModal.getByRole("button", { name: "已复制配对串", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await code.inputValue());
  await page.screenshot({
    path: join(screenshots, "computer-pairing-code.png"),
    animations: "disabled",
  });
  const computer = await approvePairing(desktopModal, "工作电脑");
  assert(computer.channel.startsWith("desktop:"));
  assert.equal(await connectionPanel.getByRole("article", { name: "工作电脑" }).count(), 1);
  const assisted = await page.evaluate((channel) => {
    const assisted = `assisted:${crypto.randomUUID()}`;
    const config = window.__pairingFixtures.get(channel);
    window.__pairingFixtures.set(assisted, {
      ...config,
      delegated: true,
      peerName: "协助配对电脑",
      peerFingerprint: "QA-DEVICE-001",
      room: crypto.randomUUID(),
    });
    window.__deviceStorage.set("assisted-registry", JSON.stringify([assisted]));
    return assisted;
  }, computer.channel);
  await mobileTab.click();
  await computerTab.click();
  const assistedRow = connectionPanel.getByRole("article", { name: "协助配对电脑" });
  const desktopRow = connectionPanel.getByRole("article", { name: "工作电脑" });
  await assistedRow.getByText("未连接", { exact: true }).waitFor();
  assert.equal(await desktopRow.count(), 1);
  await desktopRow.getByRole("switch", { name: "允许控屏", checked: false }).click();
  await permission.getByRole("button", { name: "允许控屏" }).click();
  await desktopRow.getByRole("switch", { name: "允许控屏", checked: true }).waitFor();
  await assistedRow.getByRole("switch", { name: "允许控屏", checked: false }).waitFor();
  await page.screenshot({
    path: join(screenshots, "computer-paired-devices.png"),
    animations: "disabled",
  });
  const trackAndThumb = (row) =>
    row.getByRole("switch", { name: "允许控屏" }).evaluate((button) => {
      const track = button.querySelector(".toggle").getBoundingClientRect();
      const thumb = button.querySelector(".toggle > span").getBoundingClientRect();
      return thumb.left + thumb.width / 2 - (track.left + track.width / 2);
    });
  assert((await trackAndThumb(desktopRow)) > 0);
  assert((await trackAndThumb(assistedRow)) < 0);
  await assistedRow.getByRole("button", { name: "重新连接" }).click();
  await assistedRow.getByText("连接中", { exact: true }).waitFor();
  assert.equal((await lastCall("remote_connect")).channel, assisted);
  await assistedRow.getByRole("button", { name: "断开本次连接" }).click();
  await assistedRow.getByText("未连接", { exact: true }).waitFor();
  await assistedRow.getByRole("button", { name: "永久解除配对" }).click();
  await revoke.getByText(/协助配对电脑/).waitFor();
  await revoke.getByRole("button", { name: "永久解除配对" }).click();
  await assistedRow.waitFor({ state: "hidden" });
  await connectionPanel
    .getByRole("article", { name: "工作电脑" })
    .getByText("已连接", { exact: true })
    .waitFor();
  await mobileTab.click();
  await secondRow.getByText("已连接", { exact: true }).waitFor();
  checks.push("independent_paired_devices_qr_and_key_modals_and_targeted_actions");
  const download = page.locator("summary").filter({ hasText: "下载或打开 Lumo 移动端" });
  await download.press("Enter");
  assert(await download.evaluate((summary) => summary.parentElement.open));
  await page.getByAltText("扫码下载安卓应用").waitFor();
  const androidQr = await page.getByAltText("扫码下载安卓应用").getAttribute("src");
  assert(
    new URL(
      await page.getByRole("link", { name: "打开安卓应用下载页面" }).getAttribute("href"),
    ).searchParams.get("platform") === "android",
  );
  await page.getByRole("button", { name: "苹果网页版", exact: true }).click();
  await page.getByAltText("扫码打开苹果网页版").waitFor();
  assert.notEqual(await page.getByAltText("扫码打开苹果网页版").getAttribute("src"), androidQr);
  const iosLink = page.getByRole("link", { name: "打开苹果网页版入口" });
  assert.equal(new URL(await iosLink.getAttribute("href")).searchParams.get("platform"), "ios");
  // The browser path must open a real target; native opener is separately checked in WebKit.
  await page
    .context()
    .route("**/connect?platform=ios", (route) =>
      route.fulfill({ body: "移动端入口", contentType: "text/html" }),
    );
  const popupPromise = page.waitForEvent("popup");
  await iosLink.click();
  const popup = await popupPromise;
  await popup.waitForURL("**/connect?platform=ios");
  assert(popup.url().includes("/connect?platform=ios"));
  await popup.close();
  checks.push("separate_mobile_platform_qr_and_working_entry_link");
  await computerTab.click();
  await accessSwitch.click();
  await page.getByRole("switch", { name: "允许远程协作", checked: true }).waitFor();
  await accessSwitch.click();
  await page.getByRole("switch", { name: "允许远程协作", checked: false }).waitFor();
  await desktopRow.getByRole("switch", { name: "允许控屏", checked: true }).waitFor();
  assert.equal(await accessGuide.count(), 0);
  assert.equal(await page.getByRole("button", { name: "生成配对串", exact: true }).count(), 1);
  const availability = page.locator("summary").filter({ hasText: "休眠、唤醒与其他设置" });
  const wakeSettings = page.locator("summary").filter({ hasText: "睡眠唤醒设置" });
  await availability.press("Enter");
  await wakeSettings.waitFor();
  await wakeSettings.press("Space");
  await page.getByRole("textbox", { name: "唤醒网卡地址" }).waitFor();
  await availability.press("Enter");
  await wakeSettings.waitFor({ state: "hidden" });
  await page.getByRole("tab", { name: "协作任务", exact: true }).click();
  await page.getByText("暂无可分派任务的电脑", { exact: true }).waitFor();
  assert.equal(await accessSwitch.count(), 0);
  await mobileTab.click();
  assert.equal(await accessSwitch.getAttribute("aria-checked"), "false");
  assert.equal(await accessGuide.count(), 0);
  checks.push("original_segmented_tabs_shared_switch_and_contextual_empty_states");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      respondTeam: async (...args) => {
        window.__teamResponse = args;
      },
    });
    h.getState().update({
      activeSession: "team",
      tool: null,
      sessions: h.getState().sessions.map((s) =>
        s.id === "team"
          ? {
              ...s,
              teamRun: {
                ...s.teamRun,
                status: "waiting",
                governance: {
                  kind: "presentation",
                  reviewerId: "r1",
                  reason: "由产品负责人统筹，界面质量工程师独立验收。",
                  artifacts: [
                    {
                      path: "research.md",
                      title: "调研资料",
                      summary: "核验后的资料与来源，供整合角色按需查看。",
                      roleId: "r0",
                      taskId: "a",
                    },
                  ],
                  finalArtifacts: [],
                  interaction: {
                    id: "question",
                    kind: "question",
                    question: "这份产品介绍面向哪类用户，预期制作几页？",
                    options: ["面向新用户，三页产品介绍", "面向企业客户，五页方案介绍"],
                    roleIds: [],
                    requestedBy: "r0",
                  },
                },
              },
            }
          : s,
      ),
    });
  });
  await render("app");
  await page.locator(".welcome").waitFor();
  assert.equal(await page.getByRole("region", { name: "团队需要你的确认" }).count(), 0);
  assert.equal(await page.locator(".team-progress-summary").count(), 0);
  await page.screenshot({
    path: join(screenshots, "team-empty-without-prompts.png"),
  });
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((s) =>
        s.id === "team"
          ? {
              ...s,
              messages: [
                {
                  id: "u",
                  role: "user",
                  name: "你",
                  time: Date.now(),
                  blocks: [
                    {
                      id: "user-text",
                      type: "text",
                      text: "请团队制作一份产品介绍演示文稿",
                    },
                  ],
                },
              ],
            }
          : s,
      ),
    });
  });
  await page.getByRole("region", { name: "团队需要你的确认" }).waitFor();
  checks.push("empty_conversation_hides_stale_workflow_and_questions");
  await page.getByRole("button", { name: "面向新用户，三页产品介绍", exact: true }).click();
  await page.screenshot({
    path: join(screenshots, "team-requirements-confirmation.png"),
  });
  await page.getByRole("button", { name: "提交并继续", exact: true }).click();
  assert.equal((await page.evaluate(() => window.__teamResponse))[2], "面向新用户，三页产品介绍");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.getState().update({
      sessions: h.getState().sessions.map((s) =>
        s.id === "team"
          ? {
              ...s,
              teamRun: {
                ...s.teamRun,
                governance: {
                  ...s.teamRun.governance,
                  interaction: {
                    id: "new-role",
                    kind: "create_role",
                    question: "需要独立审核代码，是否创建代码审核员并加入团队？",
                    options: [],
                    roleIds: [],
                    requestedBy: "r0",
                    draft: {
                      name: "代码审核员",
                      identity: "审核实现正确性与维护性，核对真实测试与交付证据。",
                    },
                  },
                },
              },
            }
          : s,
      ),
    });
  });
  const createRole = page.getByRole("button", { name: "创建并启用角色", exact: true });
  await createRole.waitFor();
  assert.equal(
    await page.getByRole("combobox", { name: "新角色的执行 Agent" }).evaluate((el) => el.tagName),
    "BUTTON",
  );
  await page.screenshot({
    path: join(screenshots, "team-role-admission.png"),
  });
  await createRole.click();
  const response = await page.evaluate(() => window.__teamResponse);
  assert.equal(response[3], true);
  assert.equal(response[4].name, "代码审核员");
  assert.equal(response[4].agentId, "qa");
  checks.push("human_confirmation_and_new_role_admission_forms");
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    checks,
    errors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(qaRoot, "collaboration-ui-result.json"), JSON.stringify(report, null, 2));
  console.log(report);
} catch (error) {
  console.error({
    errors,
    state: await page.evaluate(() => ({
      hub: {
        session: window.__qa.hub.getState().activeSession,
        tool: window.__qa.hub.getState().tool,
      },
      dock: window.__qa.dock.getState(),
      body: document.body.innerText.slice(-3000),
    })),
  });
  await page.screenshot({
    path: join(screenshots, "collaboration-failure.png"),
  });
  throw error;
} finally {
  await browser.close();
  server.close();
}
