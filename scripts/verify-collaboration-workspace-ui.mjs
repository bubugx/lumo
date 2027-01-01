import assert from "node:assert/strict";
import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";

const output = resolve(process.env.LUMO_QA_OUTPUT || "work/collaboration-workspace-qa");
const dist = join(output, "dist");
await mkdir(output, { recursive: true });
const now = Date.now();
const roles = [
  { id: "lead", name: "项目统筹" },
  { id: "dev", name: "开发工程师" },
  { id: "reviewer", name: "质量复核" },
].map((role) => ({
  ...role,
  agentId: "qa",
  profileId: "",
  identity: "验证实际工作成果",
  color: "#777",
}));
const task = (id, roleId, title, status, phase, messageId, dependsOn = []) => ({
  id,
  roleId,
  title,
  status,
  phase,
  messageId,
  instruction: title,
  dependsOn,
  handoffFrom: dependsOn,
  paths: [],
  access: "read",
});
const tasks = [
  task("plan", "lead", "明确协作范围与验收", "completed", "plan", "m-plan"),
  task("build", "dev", "实现设备任务关联", "running", "work", "m-build", ["plan"]),
  task("review", "reviewer", "独立复核真实成果", "pending", "review", "m-review", ["build"]),
];
const base = {
  id: "workspace-qa",
  name: "多设备协作工作台验证",
  workspaceId: "project",
  agentId: "qa",
  profileId: "",
  mode: "team",
  roleIds: roles.map((role) => role.id),
  nativeIds: {},
  created: now - 200000,
  status: "thinking",
  messages: [
    {
      id: "user",
      role: "user",
      name: "你",
      time: now - 180000,
      blocks: [{ id: "u", type: "text", text: "完善设备任务关联并独立复核" }],
    },
    {
      id: "m-plan",
      role: "assistant",
      name: "项目统筹",
      roleId: "lead",
      agentId: "qa",
      teamRunId: "workflow-qa",
      teamTaskId: "plan",
      runId: "attempt-plan",
      time: now - 150000,
      finishedAt: now - 120000,
      status: "completed",
      blocks: [{ id: "p", type: "text", text: "成员公开规划记录：开发与独立复核按真实任务衔接。" }],
    },
    {
      id: "m-build",
      role: "assistant",
      name: "开发工程师",
      roleId: "dev",
      agentId: "qa",
      teamRunId: "workflow-qa",
      teamTaskId: "build",
      runId: "attempt-build",
      time: now - 60000,
      status: "thinking",
      blocks: [
        { id: "b", type: "text", text: "成员公开执行记录：已建立设备任务关联，正在检查回执。" },
      ],
    },
  ],
  teamRun: {
    id: "workflow-qa",
    userMessageId: "user",
    coordinatorId: "lead",
    status: "active",
    selectionMode: "auto",
    availableRoleIds: roles.map((role) => role.id),
    memberIds: roles.map((role) => role.id),
    tasks,
    requirements: [{ id: "r1", description: "设备回执与任务结果可追溯", taskIds: ["build"] }],
    governance: {
      kind: "development",
      reviewerId: "reviewer",
      reason: "开发与独立复核分离",
      artifacts: [],
      finalArtifacts: [],
    },
    collaboration: {
      policy: "task-isolation",
      sourceRoot: "/tmp/lumo-workspace-qa",
      baseCommit: "base-version",
      attempts: [
        {
          attemptId: "attempt-build",
          taskId: "build",
          roleId: "dev",
          deviceId: "local",
          workingDirectory: "/tmp/lumo-workspace-qa/task-build",
          workcopyId: "copy-build",
          inputCommit: "base-version",
          inputManifestIds: [],
          contextSources: ["objective", "brief"],
          state: "prepared",
          createdAt: now - 60000,
        },
      ],
      manifests: [],
    },
  },
};
const consolePlugin = {
  id: "lumo.team-console",
  path: "/fixture/team-console",
  enabled: true,
  manifest: JSON.parse(await readFile(resolve("plugins/team-console/lumo.plugin.json"), "utf8")),
  panelHtml: await readFile(resolve("plugins/team-console/panel.html"), "utf8"),
  script: await readFile(resolve("plugins/team-console/index.js"), "utf8"),
};
const seed = JSON.stringify({ roles, sessions: [base], consolePlugin });
const entry = `import React from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{useToolDock}from'./lib/tool-dock';import{deviceCoordinator,devices}from'./lib/devices';import{navigateCollaboration,useCollaborationNavigation}from'./lib/collaboration-actions';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';import'./motion.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');localStorage.setItem('lumo.composer.draft.v1:chat:workspace-qa',JSON.stringify({text:'已有草稿：保留附件和原始约束',mentionIds:[]}));
const seed=${seed};const hub=useHub;hub.setState({ready:true,init:async()=>{},scan:async()=>{},save:async()=>{},agents:[{id:'qa',name:'验证执行器',protocol:'codex',command:'qa',args:[],description:'',color:'#777'}],detections:[{id:'qa',installed:true}],roles:seed.roles,resources:[],plugins:[],profiles:[],workspaces:[{id:'project',name:'验收项目',path:'/tmp/lumo-workspace-qa'}],sessions:seed.sessions,activeSession:'workspace-qa',activeWorkspace:'project',petEnabled:false,sidebarCollapsed:false,sidebarWidth:230,tool:null,activityFloatEnabled:false,notify:text=>hub.setState({notice:text}),send:async(...args)=>{window.__sends.push(args)}});
window.__sends=[];window.__roleSaveFailure=false;window.__roleSaves=0;hub.setState({save:async()=>{window.__roleSaves++;if(window.__roleSaveFailure){window.__roleSaveFailure=false;throw Error('fixture角色配置保存中断')}}});window.__qa={hub,dock:useToolDock,nav:useCollaborationNavigation,manageRole:()=>navigateCollaboration(hub.getState(),{action:'manage-role',taskId:'build',attemptId:'attempt-build'}),devices,consolePlugin:seed.consolePlugin,base:structuredClone(seed.sessions[0]),target:()=>navigateCollaboration(hub.getState(),{action:'supplement',taskId:'build',attemptId:'attempt-build'}),setSession:session=>hub.setState({sessions:[session]}),view:(integrationState)=>{const session=structuredClone(hub.getState().sessions[0]);session.status='idle';session.messages=session.messages.map(m=>({...m,status:m.role==='assistant'?'completed':m.status,finishedAt:Date.now()}));session.teamRun.status='complete';session.teamRun.tasks=session.teamRun.tasks.map(t=>({...t,status:'completed'}));session.teamRun.review={snapshot:'integration-tree',verdict:'pass',evidence:['独立复核基于整合版本通过'],checks:[{requirementId:'r1',passed:true,evidence:'回执与任务一致'}]};session.teamRun.collaboration.manifests=[{id:'manifest-build',taskId:'build',attemptId:'attempt-build',workcopyId:'copy-build',inputCommit:'base-version',commit:'manifest-version',tree:'manifest-tree',files:[{path:'src/device.ts'}],succeeded:true,checkpoint:false,createdAt:Date.now()}];if(integrationState)session.teamRun.collaboration.integration={id:'integration',manifestIds:['manifest-build'],baseCommit:'base-version',commit:'integration-version',tree:'integration-tree',workingDirectory:'/tmp/lumo-workspace-qa/integration',state:integrationState};hub.setState({sessions:[session]});return session;}};
window.__transportCalls=[];window.__proofStopped=false;window.__resolveFailure=false;window.__holdResolve=false;window.__blockFinalize=false;
window.__remoteManifest={id:'remote-checkpoint',taskId:'remote-child',attemptId:'remote-attempt',workcopyId:'remote-copy',inputCommit:'base-version',commit:'checkpoint-version',tree:'checkpoint-tree',files:[{path:'src/checkpoint.ts'}],succeeded:false,checkpoint:true,createdAt:Date.now()};
window.__qa.openRecovery=()=>{const session=structuredClone(window.__qa.base);session.teamRun.collaboration.imports=[];hub.setState({sessions:[session],notice:''});deviceCoordinator.runs=[{id:'remote-run',title:'远端接续验证',created:Date.now(),aggregate:false,origin:{sessionId:session.id,userMessageId:'user',sessionName:session.name,deviceName:'本机'},tasks:[{id:'remote-task',deviceId:'linux',deviceName:'Linux-Dev-04',workspaceId:'project',agentId:'qa',instruction:'远端阶段任务',status:'error',sessionId:'remote-session',execution:{isolated:true,workflowId:'workflow-qa',taskId:'build',sourceAttemptId:'attempt-build',roleId:'dev',roleName:'开发工程师'}}]}];useCollaborationNavigation.setState({targets:{},recovery:{sessionId:session.id,taskId:'remote-task'}})};
window.__qa.collaborationAction=args=>navigateCollaboration(hub.getState(),args);
const nativeSnapshotFor=devices.snapshotFor.bind(devices);devices.snapshotFor=id=>id==='linux'?{status:'connected',snapshot:{sessions:[],workspaces:[],agents:[],capabilities:['device_tasks','collaboration_workcopies'],updated:Date.now()}}:nativeSnapshotFor(id);
const nativeRequest=devices.requestToDevice.bind(devices);devices.requestToDevice=async(id,method,args={})=>{if(id!=='linux')return nativeRequest(id,method,args);window.__transportCalls.push({id,method,args});if(method==='device_task_state')return{taskId:'remote-task',sessionId:'remote-session',quiescent:window.__proofStopped,terminalState:window.__proofStopped?'cancelled':'running',receiptId:'terminal-proof'};if(method==='device_task_artifacts')return{workflowId:'remote-workflow',sessionId:'remote-session',manifests:[window.__remoteManifest]};if(method==='device_task_bundle')return{data:'fixture-bundle',nextOffset:null};throw Error('Unexpected fixture transport '+method)};
createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);`;
const bridge = `export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=t=>new Date(t).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;window.__calls=[];window.__vault={'assisted-registry':JSON.stringify(['assisted:00000000-0000-4000-8000-000000000001'])};window.__authorizedConfig={server:'https://fixture.invalid',room:'fixture-room',desktopToken:'fixture-token',mobileToken:'fixture-client-token',key:'fixture-key',expires:0,trusted:true,delegated:true,peerName:'手机批准的电脑 B',peerFingerprint:'B832 8044 15C0 C7D1 542E 530C 71B7 F123',approvedAt:Date.now(),revokePending:false};window.__revision=0;window.__holdPrepare=false;window.__finalizeFailure=false;export async function call(command,args={}){window.__calls.push({command,args});if(command==='host_collaboration_read'){window.__lastReadBlock=window.__blockFinalize;return {...structuredClone(window.__qa.hub.getState().sessions[0].teamRun.collaboration),summary:{canFinalize:!window.__blockFinalize,finalizeBlockedReason:window.__blockFinalize?'目标工作区存在待处理改动，暂不能合入':''}}};if(['host_collaboration_track_remote','host_collaboration_import','host_collaboration_resolve_remote'].includes(command)){if(command==='host_collaboration_resolve_remote'&&window.__holdResolve)await new Promise(r=>window.__releaseResolve=r);if(command==='host_collaboration_resolve_remote'&&window.__resolveFailure){window.__resolveFailure=false;throw Error('接续安排回执暂未返回，请保留现有安排后重试')}const current=structuredClone(window.__qa.hub.getState().sessions[0]);if(command==='host_collaboration_import'){current.teamRun.collaboration.imports.push({id:'imported-checkpoint',taskId:'build',source:{deviceId:'linux',workflowId:'remote-workflow',taskId:'remote-child',attemptId:'remote-attempt',sessionId:'remote-session',localTaskId:'build',localAttemptId:'attempt-build',deviceTaskId:'remote-task'},manifest:args.manifest,importedCommit:'checkpoint-version',createdAt:Date.now()})}return{id:current.teamRun.id,sessionId:current.id,revision:++window.__revision,status:current.status,teamRun:current.teamRun}};if(command==='import_attachment')return {id:'draft-attachment',name:args.name,path:'/tmp/lumo-workspace-qa/draft.txt',mime:'text/plain',size:20};if(command==='host_collaboration_diff')return args.offset?{text:'diff --git a/src/device.ts b/src/device.ts\\n+verified receipt\\n',nextOffset:null,version:'manifest-version',baseCommit:'base-version'}:{text:'diff --git a/src/device.ts b/src/device.ts\\n-old receipt\\n+new receipt\\n',nextOffset:80,version:'manifest-version',baseCommit:'base-version'};if(['host_collaboration_prepare_integration','host_collaboration_finalize','host_collaboration_reconcile'].includes(command)){if(command==='host_collaboration_prepare_integration'&&window.__holdPrepare)await new Promise(r=>window.__releasePrepare=r);if(command==='host_collaboration_finalize'&&window.__finalizeFailure){window.__finalizeFailure=false;throw Error('合入回执暂未返回，请核对上次合入')}const state=window.__qa.hub.getState();const session=structuredClone(state.sessions[0]);session.teamRun.collaboration.integration={id:'integration',manifestIds:['manifest-build'],baseCommit:'base-version',commit:'integration-version',tree:'integration-tree',workingDirectory:'/tmp/lumo-workspace-qa/integration',state:command==='host_collaboration_prepare_integration'?'prepared':'finalized'};return{id:session.teamRun.id,sessionId:session.id,revision:++window.__revision,status:'idle',teamRun:session.teamRun}}if(command==='desktop_device_info')return{name:'本机电脑 A'};if(command==='device_controller_storage'){if(args.action==='read')return window.__vault[args.key]??null;if(args.action==='write')window.__vault[args.key]=args.value;if(args.action==='remove')delete window.__vault[args.key];return;}if(command==='remote_credentials'){if(args.channel==='assisted:00000000-0000-4000-8000-000000000001'){if(args.clear)window.__authorizedConfig=null;else if(args.value)window.__authorizedConfig=args.value;return window.__authorizedConfig}return null;}if(command==='remote_revoke'){if(window.__revokeFailure){window.__revokeFailure=false;throw Error('fixture revoke interrupted')}return {revoked:true};}if(command==='workspace_directory')return '/tmp';if(command==='project_apps')return [];if(command==='git_changes')return {files:[],branch:''};if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file','git_file_original'].includes(command))return '';if(command==='terminal_list')return [];if(command==='session_deliveries')return{resources:[],errors:[]};return [];}`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "warn",
  build: { outDir: dist, emptyOutDir: true },
  plugins: [
    {
      name: "workspace-collaboration-fixture",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0workspace-bridge";
        if (source === "@tauri-apps/api/event") return "\0workspace-events";
      },
      load(id) {
        if (id === "\0workspace-bridge") return bridge + "\nexport { call as callWithProgress };";
        if (id === "\0workspace-events")
          return "export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=async()=>{};";
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return entry;
      },
    },
  ],
});
const server = createServer(async (request, response) => {
  try {
    const path = resolve(dist, "." + decodeURIComponent((request.url || "/").split("?")[0]));
    assert(path === dist || path.startsWith(dist + "/"));
    const file = path === dist ? join(dist, "index.html") : path;
    response.setHeader(
      "content-type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "application/octet-stream",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 940 } });
const errors = [],
  checks = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (name) => page.getByRole("button", { name, exact: true });

async function verifyCollaborationRetry() {
  await page.evaluate(() => {
    const { base, hub, setSession } = window.__qa;
    const session = structuredClone(base);
    const worker = session.teamRun.tasks.find((task) => task.id === "build");
    const failure = session.messages.find((message) => message.id === "m-build");
    session.teamRun.status = "error";
    session.status = "error";
    worker.status = "error";
    failure.status = "error";
    failure.sendError = "工作区存在未解决的 Git 冲突，请解决后继续协作。";
    setSession(session);
    const originalControl = hub.getState().controlTeam;
    window.__retryCalls = [];
    hub.setState({
      controlTeam: async (...args) => {
        window.__retryCalls.push(args);
        await new Promise((done) => (window.__releaseRetry = done));
        hub.setState({ controlTeam: originalControl });
      },
    });
  });
  await page
    .locator("#message-m-build .message-error")
    .getByText("工作区存在未解决的 Git 冲突，请解决后继续协作。", { exact: true })
    .waitFor();
  const retry = button("重新执行协作");
  await retry.evaluate((node) => {
    node.click();
    node.click();
  });
  await page.waitForFunction(() =>
    document.querySelector(".team-progress-control[aria-busy='true']"),
  );
  assert.equal(await retry.isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => window.__retryCalls), [["workspace-qa", "resume"]]);
  await page.evaluate(() => window.__releaseRetry());
  await page.waitForFunction(
    () => !document.querySelector(".team-progress-control[aria-busy='true']"),
  );

  await page.evaluate(() => window.__qa.setSession(structuredClone(window.__qa.base)));
  checks.push("failure-reason-stays-in-conversation-and-retry-has-single-pending-action");
}

async function verifyProgressLayout() {
  const progress = page.locator(".team-workflow").locator(".team-progress-bar");
  const open = progress.getByRole("button", { name: "查看协作", exact: true });
  await open.waitFor();
  await progress.evaluate((bar) =>
    Promise.all(
      bar
        .closest(".app-shell")
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  assert.equal(await progress.locator(".team-progress-actions > button").count(), 2);
  assert.equal(await progress.getByRole("button", { name: "暂停协作", exact: true }).count(), 1);
  assert.equal(await page.locator(".team-workflow > .team-live-status").count(), 0);
  const layout = await progress.evaluate((bar) => {
    const center = (selector) => {
      const rect = bar.querySelector(selector).getBoundingClientRect();
      return rect.y + rect.height / 2;
    };
    const button = bar.querySelector(".text-button");
    const tray = bar.closest(".task-tray");
    const composer = tray.nextElementSibling;
    const trayRect = tray.getBoundingClientRect();
    const composerRect = composer.getBoundingClientRect();
    const trayStyle = getComputedStyle(tray);
    return {
      height: bar.getBoundingClientRect().height,
      overflow: bar.scrollWidth > bar.clientWidth + 1,
      icon: center(".team-progress-icon svg"),
      heading: center(".team-progress-heading strong"),
      state: center(".team-progress-state"),
      track: center(".team-progress-track"),
      count: center(".team-progress-count"),
      running: center(".team-progress-meta > span:last-child"),
      buttonBackground: getComputedStyle(button).backgroundColor,
      directlyAboveComposer: composer.matches(".conversation-composer-frame"),
      gapAboveComposer: composerRect.top - bar.getBoundingClientRect().bottom,
      insetStart: trayRect.left - composerRect.left,
      insetEnd: composerRect.right - trayRect.right,
      corners: [trayStyle.borderTopLeftRadius, trayStyle.borderBottomLeftRadius],
      bottomEdge: trayStyle.borderBottomWidth,
    };
  });
  assert(!layout.overflow);
  assert(layout.height <= 40, `Expected a compact collaboration bar, got ${layout.height}px`);
  assert(Math.abs(layout.icon - layout.heading) < 1);
  assert(Math.abs(layout.state - layout.heading) < 1);
  assert(Math.abs(layout.track - layout.count) < 1);
  assert(Math.abs(layout.running - layout.count) < 1);
  if (page.viewportSize().width === 1440) assert(Math.abs(layout.track - layout.heading) < 1);
  assert.equal(layout.buttonBackground, "rgba(0, 0, 0, 0)");
  assert(layout.directlyAboveComposer);
  assert(Math.abs(layout.gapAboveComposer) < 1);
  const inset = page.viewportSize().width > 700 ? 12 : 6;
  assert(Math.abs(layout.insetStart - inset) < 1);
  assert(Math.abs(layout.insetEnd - inset) < 1);
  assert.deepEqual(layout.corners, ["16px", "0px"]);
  assert.equal(layout.bottomEdge, "0px");
}

async function verifyDockedProgress() {
  await verifyProgressLayout();
  await page.screenshot({ path: join(output, "collaboration-progress-docked-light.png") });

  await page.setViewportSize({ width: 480, height: 940 });
  await button("收起侧边栏").click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.mouse.move(10, 60);
  await verifyProgressLayout();
  await page.screenshot({ path: join(output, "collaboration-progress-docked-dark.png") });

  await page.evaluate(() => {
    const { base, setSession } = window.__qa;
    setSession({
      ...structuredClone(base),
      execution: {
        id: "goal",
        kind: "goal",
        objective: "按照验收目标检查当前协作状态以及任务之间的依赖关系。".repeat(10),
        status: "active",
        createdAt: Date.now(),
        elapsedMs: 0,
        iterations: 1,
      },
      queuedMessages: [
        {
          id: "queued-review",
          role: "user",
          name: "你",
          time: Date.now(),
          blocks: [{ id: "queued-text", type: "text", text: "查看协作结果" }],
        },
      ],
    });
  });
  const tray = page.locator(".task-tray");
  await tray.locator(".execution-mode-bar").waitFor();
  assert.equal(await tray.count(), 1);
  assert.deepEqual(
    await tray.locator(":scope > *").evaluateAll((rows) => rows.map((row) => row.classList[0])),
    ["execution-mode-bar", "queue-tray", "team-workflow"],
  );
  const objective = tray.locator(".execution-mode-summary > span");
  assert(await objective.evaluate((node) => node.scrollWidth > node.clientWidth));
  await verifyProgressLayout();
  checks.push(
    "team-progress-shares-the-goal-tray-and-touches-the-composer-on-wide-and-narrow-layouts",
  );
}

async function verifyWorkspace() {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator("#message-m-build").waitFor();
  if (process.argv.includes("--progress-layout")) {
    await verifyDockedProgress();
    assert.deepEqual(errors, []);
    await writeFile(
      join(output, "result.json"),
      JSON.stringify({ ok: true, checks, errors }, null, 2),
    );
    console.log(`Docked collaboration progress verified: ${output}`);
    return;
  }
  assert.equal(
    await page
      .locator(".team-workflow")
      .evaluate((node) => Boolean(node.closest(".composer-wrap"))),
    true,
  );
  assert.match(await page.locator("#message-m-plan").innerText(), /成员公开规划记录/);
  checks.push("original-inline-progress-and-default-member-messages");
  await page.evaluate(() => {
    const session = structuredClone(window.__qa.base);
    const attempt = session.messages.find((message) => message.id === "m-build");
    const older = {
      ...attempt,
      id: "m-previous",
      runId: "attempt-previous",
      status: "completed",
      finishedAt: attempt.time - 1,
    };
    session.messages.splice(session.messages.indexOf(attempt), 0, older);
    attempt.status = session.status = "approval";
    attempt.approval = { id: "ask-now", title: "确认目标版本", question: true };
    attempt.blocks = [];
    session.collaborationView = "summary";
    window.__qa.setSession(session);
  });
  const conversation = page.locator('.conversation[data-session-id="workspace-qa"]');
  const attention = conversation.getByRole("region", { name: "需要我处理", exact: true });
  // Previously saved conversations can still carry the retired summary preference.
  await page.locator("#message-m-previous").waitFor({ state: "visible" });
  await page.locator('#message-m-build [data-approval-id="ask-now"]').waitFor();
  assert.equal(await attention.count(), 0);
  assert.equal(await conversation.locator(".team-preparation, .team-live-status").count(), 0);
  await page.evaluate(() =>
    window.__qa.collaborationAction({
      action: "focus",
      requestId: "approval:m-build:ask-now",
      taskId: "build",
      attemptId: "attempt-build",
    }),
  );
  await page.waitForFunction(() =>
    document.activeElement?.matches("#message-m-build .approval-card"),
  );
  await page.evaluate(() =>
    window.__qa.collaborationAction({
      action: "source-session",
      taskId: "build",
      attemptId: "attempt-previous",
    }),
  );
  await page.waitForFunction(() => document.activeElement?.id === "message-m-previous");
  await page.evaluate(() => {
    const session = structuredClone(window.__qa.base);
    session.teamRun.status = "waiting";
    session.teamRun.governance.interaction = {
      kind: "question",
      id: "confirm-plan",
      options: [],
      roleIds: [],
      question: "确认验收目标？",
      requestedBy: "lead",
    };
    window.__qa.setSession(session);
  });
  await conversation.locator('[data-team-request-id="confirm-plan"]').waitFor();
  assert.equal(await attention.count(), 0);
  await page.evaluate(() =>
    window.__qa.collaborationAction({ action: "focus", requestId: "confirm-plan" }),
  );
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-team-request-id") === "confirm-plan",
  );
  await page.evaluate(() => {
    const { hub, setSession } = window.__qa;
    const session = structuredClone(window.__qa.base);
    session.mode = "single";
    const attempt = session.messages.find((message) => message.id === "m-build");
    delete attempt.teamRunId;
    delete attempt.teamTaskId;
    attempt.status = session.status = "approval";
    attempt.approval = { id: "role-permission", title: "确认操作", question: false };
    const originalApprove = hub.getState().approve;
    window.__roleApproval = null;
    hub.setState({
      approve: async (message, allow) => {
        window.__roleApproval = { messageId: message.id, approvalId: message.approval.id, allow };
        hub.setState({ approve: originalApprove });
      },
    });
    setSession(session);
  });
  const permission = conversation.locator('#message-m-build [data-approval-id="role-permission"]');
  await permission.waitFor();
  assert.equal(await attention.count(), 0);
  await permission.getByRole("button", { name: "允许此次操作", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__roleApproval), {
    messageId: "m-build",
    approvalId: "role-permission",
    allow: true,
  });
  await page.evaluate(() => window.__qa.setSession(structuredClone(window.__qa.base)));
  checks.push(
    "team-question-and-confirmation-focus-original-cards-without-duplicate-summaries",
    "direct-role-permission-submits-from-original-message",
  );
  if (process.argv.includes("--role-execution")) {
    assert.deepEqual(errors, []);
    await writeFile(
      join(output, "result.json"),
      JSON.stringify({ ok: true, checks, errors }, null, 2),
    );
    console.log(`Role execution UI verified: ${output}`);
    return;
  }
  await verifyCollaborationRetry();
  const editor = page.locator('.conversation [contenteditable="true"]').last();
  await editor.evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["attachment"], "draft-note.txt", { type: "text/plain" }));
    node
      .closest(".conversation")
      .dispatchEvent(
        new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      );
  });
  await page.getByRole("button", { name: "移除附件 draft-note.txt" }).waitFor();
  const draft = await editor.innerText();
  await page.evaluate(() => window.__qa.target());
  await page.getByText(/补充给：开发工程师/).waitFor();
  assert.equal(await editor.innerText(), draft);
  assert.equal(await page.getByRole("button", { name: "移除附件 draft-note.txt" }).count(), 1);
  assert.equal(await page.evaluate(() => window.__sends.length), 0);
  checks.push("target-addition-preserves-draft-and-attachment");
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    hub.setState({
      sessions: hub.getState().sessions.map((session) => ({
        ...session,
        teamRun: {
          ...session.teamRun,
          tasks: session.teamRun.tasks.map((task) =>
            task.id === "build" ? { ...task, status: "completed" } : task,
          ),
        },
      })),
    });
  });
  await button("发送补充要求").click();
  await page.getByText(/任务已结束、暂停或改派/).waitFor();
  assert.equal(await editor.innerText(), draft);
  assert.equal(await page.getByRole("button", { name: "移除附件 draft-note.txt" }).count(), 1);
  assert.equal(await page.evaluate(() => window.__sends.length), 0);
  checks.push("stale-target-rejected-with-draft-retained");
  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [480, "light"],
    [480, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 940 });
    if (width === 480 && theme === "light") {
      await page.screenshot({ path: join(output, "workspace-480-sidebar-open-boundary.png") });
      await button("收起侧边栏").click();
    }
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await page.screenshot({ path: join(output, `workspace-${width}-${theme}.png`) });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
  }
  await page.setViewportSize({ width: 1440, height: 940 });
  await button("展开侧边栏").click();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    window.__qa.nav.setState({ targets: {} });
    window.__qa.view();
    window.__holdPrepare = true;
  });
  await button("查看并合入").click();
  assert.equal(await button("查看并合入").isDisabled(), true);
  await page.evaluate(() => window.__releasePrepare());
  await page.getByRole("dialog", { name: "查看协作成果并合入" }).waitFor();
  assert.equal(
    await page.evaluate(
      () =>
        window.__calls.filter((c) => c.command === "host_collaboration_prepare_integration").length,
    ),
    1,
  );
  await button("查看成果差异").click();
  await page.getByTestId("collaboration-diff-reader").waitFor();
  await page.getByText("manifest-version", { exact: true }).waitFor();
  await button("读取下一页").click();
  await page.getByText(/verified receipt/).waitFor();
  const diffCalls = await page.evaluate(() =>
    window.__calls.filter((c) => c.command === "host_collaboration_diff"),
  );
  assert.deepEqual(
    diffCalls.map((c) => c.args.offset),
    [0, 80],
  );
  assert(
    diffCalls.every(
      (c) =>
        c.args.manifestId === "manifest-build" &&
        c.args.sessionId === "workspace-qa" &&
        c.args.id === "workflow-qa",
    ),
  );
  await page.screenshot({ path: join(output, "immutable-inspection.png") });
  await page.getByRole("dialog").last().getByRole("button", { name: "关闭弹窗" }).click();
  await page.evaluate(() => (window.__finalizeFailure = true));
  await button("合入已验收版本").click();
  await page.getByText(/合入回执暂未返回/).waitFor();
  await button("核对上次合入").click();
  await page.getByText("已验收成果已合入目标工作区", { exact: true }).waitFor();
  const finalCalls = await page.evaluate(() =>
    window.__calls.filter((c) =>
      ["host_collaboration_finalize", "host_collaboration_reconcile"].includes(c.command),
    ),
  );
  assert.equal(finalCalls.length, 2);
  assert.equal(finalCalls[0].args.commandId, finalCalls[1].args.commandId);
  checks.push(
    "delivery-prepare-finalize-and-same-receipt-reconcile",
    "local-immutable-diff-pagination-and-attribution",
  );
  await page.screenshot({ path: join(output, "finalized-workspace.png") });
  await page.evaluate(() => {
    window.__qa.view("prepared");
    window.__blockFinalize = true;
    window.__holdPrepare = false;
  });
  await button("查看并合入").click();
  await page.getByText("目标工作区存在待处理改动，暂不能合入", { exact: true }).waitFor();
  assert.equal(await button("合入已验收版本").isDisabled(), true);
  await page
    .getByRole("dialog", { name: "查看协作成果并合入" })
    .getByRole("button", { name: "取消", exact: true })
    .click();
  checks.push("delivery-rechecks-authoritative-finalization-summary");
  await page.evaluate(() => window.__qa.openRecovery());
  const recovery = page.getByRole("dialog", { name: "核对并安排接续" });
  await recovery.waitFor();
  assert.equal(await button("确认安排").isDisabled(), true);
  await button("核对原任务").click();
  await page.getByText("原执行尚未确认停止，请继续等待或在源会话处理", { exact: true }).waitFor();
  assert.equal(await button("确认安排").isDisabled(), true);
  assert.equal(await page.getByRole("combobox", { name: "本机接续角色" }).count(), 0);
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((c) => c.command === "host_collaboration_resolve_remote").length,
    ),
    0,
  );
  await page.evaluate(() => {
    window.__proofStopped = true;
    window.__qa.hub.setState({ notice: "" });
  });
  await button("核对原任务").click();
  await recovery.getByText("已收到终止回执", { exact: false }).waitFor();
  const tracked = await page.evaluate(() =>
    window.__calls.filter((c) => c.command === "host_collaboration_track_remote").at(-1),
  );
  assert.equal(tracked.args.confirmation.quiescent, true);
  assert.equal(tracked.args.confirmation.receiptId, "terminal-proof");
  await button("取回已保存的阶段成果").click();
  await recovery.getByText(/checkpoint-v.*1 个文件/).waitFor();
  const transport = await page.evaluate(() => window.__transportCalls);
  assert(
    transport.some((c) => c.method === "device_task_artifacts" && c.args.taskId === "remote-task"),
  );
  assert(
    transport.some(
      (c) => c.method === "device_task_bundle" && c.args.manifestId === "remote-checkpoint",
    ),
  );
  await recovery.getByRole("combobox", { name: "本机接续角色" }).click();
  await page.getByRole("option", { name: "开发工程师", exact: true }).click();
  await recovery
    .getByRole("textbox", { name: "接续任务", exact: true })
    .fill("复用已保存的阶段成果，在本机完成参数校验并回归。");
  await recovery
    .getByRole("textbox", { name: "处理原因", exact: true })
    .fill("原电脑已确认停止，本机继续未完成的验证。");
  await recovery.getByRole("checkbox", { name: /checkpoint-v/ }).check();
  assert.equal(await button("确认安排").isDisabled(), true);
  await recovery
    .getByRole("checkbox", {
      name: "我已核对原执行的外部副作用，确认可以进行上述安排",
      exact: true,
    })
    .check();
  await page.evaluate(() => {
    window.__resolveFailure = true;
  });
  await button("确认安排").click();
  await page.getByText("接续安排回执暂未返回，请保留现有安排后重试", { exact: true }).waitFor();
  assert.equal(
    await recovery.getByRole("textbox", { name: "处理原因", exact: true }).inputValue(),
    "原电脑已确认停止，本机继续未完成的验证。",
  );
  assert.equal(await recovery.getByRole("checkbox", { name: /checkpoint-v/ }).isChecked(), true);
  await page.screenshot({ path: join(output, "recovery-error-retains-arrangement.png") });
  await page.evaluate(() => {
    window.__holdResolve = true;
  });
  await button("确认安排").click();
  assert.equal(await button("确认安排").isDisabled(), true);
  await page.waitForFunction(() => typeof window.__releaseResolve === "function");
  await page.evaluate(() => window.__releaseResolve());
  await recovery.waitFor({ state: "detached" });
  const resolutions = await page.evaluate(() =>
    window.__calls.filter((c) => c.command === "host_collaboration_resolve_remote"),
  );
  assert.equal(resolutions.length, 2);
  assert.equal(resolutions[0].args.commandId, resolutions[1].args.commandId);
  assert.equal(resolutions[1].args.action, "reassign-local");
  assert.equal(resolutions[1].args.roleId, "dev");
  assert.equal(resolutions[1].args.sideEffectsChecked, true);
  assert.deepEqual(resolutions[1].args.reuseManifestIds, ["imported-checkpoint"]);
  checks.push(
    "recovery-requires-quiescent-proof",
    "recovery-imports-checkpoint-and-explicit-local-arrangement",
    "recovery-receipt-pending-and-error-retains-input",
  );
  await page.evaluate(() =>
    window.__qa.hub.setState({ page: "settings", settingsTarget: { tab: "remote" }, notice: "" }),
  );
  await page.getByRole("tab", { name: "电脑连接与协作", exact: true }).click();
  await page.getByRole("tab", { name: "电脑配对", exact: true }).waitFor();
  const authorized = page
    .getByRole("region", { name: "已授权访问这台电脑" })
    .getByRole("article", { name: "手机批准的电脑 B", exact: true });
  await authorized.waitFor();
  const revocationsBefore = await page.evaluate(
    () => window.__calls.filter((c) => c.command === "remote_revoke").length,
  );
  const unpair = authorized.getByRole("button", { name: "永久解除配对", exact: true });
  await unpair.click();
  const authorizationDialog = page.getByRole("dialog", { name: "永久解除配对" });
  await authorizationDialog.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.__calls.filter((c) => c.command === "remote_revoke").length),
    revocationsBefore,
  );
  await page.evaluate(() => (window.__revokeFailure = true));
  await unpair.click();
  await authorizationDialog.getByRole("button", { name: "永久解除配对", exact: true }).click();
  await authorized.getByText("设备访问已暂停，联网后可重试撤销。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__authorizedConfig.revokePending), true);
  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [480, "light"],
    [480, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 940 });
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await page.screenshot({ path: join(output, `authorized-computers-${width}-${theme}.png`) });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
  }
  await authorized.getByRole("button", { name: "重试解除配对", exact: true }).click();
  await authorized.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => window.__calls.filter((c) => c.command === "remote_revoke").length),
    revocationsBefore + 2,
  );
  assert.equal(
    await page.evaluate(() => JSON.parse(window.__vault["assisted-registry"]).length),
    0,
  );
  checks.push(
    "authorized-computers-themes-and-narrow-view",
    "authorized-computer-revocation-explicit-confirmation",
  );
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.evaluate(() => {
    const { hub, devices, nav, base } = window.__qa;
    document.documentElement.dataset.theme = "light";
    devices.state = {
      ...devices.state,
      devices: [
        { id: "linux", name: "Linux-Dev-04", platform: "linux", status: "connected" },
        { id: "offline", name: "离线电脑", platform: "darwin", status: "offline" },
      ],
    };
    nav.setState({ targets: {}, recovery: undefined });
    hub.setState({
      page: "workbench",
      sessions: [structuredClone(base)],
      activeSession: base.id,
      notice: "",
    });
  });
  const sourceBeforeRole = await page.evaluate(() =>
    JSON.stringify(window.__qa.hub.getState().sessions[0]),
  );
  await page.evaluate(() => window.__qa.manageRole());
  const roleForm = page.getByRole("dialog", { name: "编辑团队角色", exact: true });
  await roleForm.waitFor();
  await roleForm.getByRole("combobox", { name: "角色可用协作电脑", exact: true }).click();
  await page.getByRole("option", { name: "仅允许以下电脑", exact: true }).click();
  await roleForm.getByRole("checkbox", { name: /Linux-Dev-04/ }).check();
  await roleForm.getByText("离线，能力待核对", { exact: true }).waitFor();
  await roleForm.getByRole("combobox", { name: "角色执行偏好", exact: true }).click();
  await page.getByRole("option", { name: "优先协作：Linux-Dev-04", exact: true }).click();
  await roleForm.getByRole("checkbox", { name: /暂停后续自动调用/ }).check();
  await roleForm
    .getByText("新协作和角色新任务使用新配置，当前团队保留原配置；撤销电脑立即限制后续派发。", {
      exact: true,
    })
    .waitFor();
  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [480, "light"],
    [480, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 940 });
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await roleForm.locator(".role-execution-settings").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `role-settings-${width}-${theme}.png`) });
    assert.equal(await roleForm.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
  }
  await page.evaluate(() => (window.__roleSaveFailure = true));
  await roleForm.getByRole("button", { name: "保存角色", exact: true }).click();
  await roleForm.getByRole("alert").filter({ hasText: "角色配置未保存" }).waitFor();
  assert.equal(
    await roleForm.getByRole("checkbox", { name: /暂停后续自动调用/ }).isChecked(),
    true,
  );
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().roles.find((r) => r.id === "dev").automaticPaused,
    ),
    undefined,
  );
  await roleForm.getByRole("button", { name: "保存角色", exact: true }).click();
  await roleForm.waitFor({ state: "detached" });
  const configured = await page.evaluate(() =>
    window.__qa.hub.getState().roles.find((r) => r.id === "dev"),
  );
  assert.deepEqual(configured.execution, {
    allowedDeviceIds: ["linux"],
    preferredDeviceId: "linux",
  });
  assert.equal(configured.automaticPaused, true);
  assert.equal(configured.configurationVersion, 2);
  assert.equal(
    await page.evaluate(() => JSON.stringify(window.__qa.hub.getState().sessions[0])),
    sourceBeforeRole,
  );
  checks.push(
    "role-settings-reuse-original-modal-and-retain-task-scene",
    "role-remote-policy-live-status-and-themes",
    "role-save-failure-retains-draft-and-restores-prior-policy",
  );
  await page.evaluate(() => window.__qa.manageRole());
  await roleForm.getByRole("button", { name: "归档角色", exact: true }).click();
  await roleForm.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() =>
      Boolean(window.__qa.hub.getState().roles.find((r) => r.id === "dev").archivedAt),
    ),
    true,
  );
  assert.equal(
    await page.evaluate(() => JSON.stringify(window.__qa.hub.getState().sessions[0])),
    sourceBeforeRole,
  );
  await page.evaluate(() =>
    window.__qa.hub.setState({ page: "settings", settingsTarget: { tab: "roles" } }),
  );
  await page.getByRole("heading", { name: "团队角色", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "编辑 开发工程师", exact: true }).count(), 0);
  await page.getByRole("combobox", { name: "角色归档状态", exact: true }).click();
  await page.getByRole("option", { name: "已归档角色", exact: true }).click();
  await page.getByRole("button", { name: "编辑 开发工程师", exact: true }).click();
  await roleForm.getByRole("button", { name: "恢复角色", exact: true }).click();
  await roleForm.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().roles.find((r) => r.id === "dev").archivedAt,
    ),
    undefined,
  );
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().roles.find((r) => r.id === "dev").automaticPaused,
    ),
    true,
  );
  checks.push("role-archive-keeps-history-and-restores-same-identity");
  await page.getByRole("combobox", { name: "角色归档状态", exact: true }).click();
  await page.getByRole("option", { name: "当前角色", exact: true }).click();
  await page.getByRole("button", { name: "查看 开发工程师 的记录与资料", exact: true }).click();
  await page.getByRole("button", { name: /^资料/ }).click();
  await page
    .getByText(
      "已验收成果会形成提议，采纳后才可按任务相关性读取。撤回的资料不再用于新对话上下文或新一轮协作；当前团队已固定的资料与历史来源记录保留。",
      { exact: true },
    )
    .waitFor();
  await page.screenshot({ path: join(output, "role-memory-lifecycle-480-dark.png") });
  checks.push("role-configuration-and-memory-explain-workflow-template-boundary");
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.evaluate(() => {
    const { hub, base, consolePlugin, nav } = window.__qa;
    nav.setState({ targets: {}, roleManagement: undefined });
    document.documentElement.dataset.theme = "light";
    hub.setState({
      page: "workbench",
      sessions: [structuredClone(base)],
      plugins: [consolePlugin],
      activeSession: base.id,
      tool: null,
      pluginId: "",
      pluginSurface: "",
      sidebarCollapsed: false,
      notice: "",
    });
  });
  await page.setViewportSize({ width: 480, height: 940 });
  await button("收起侧边栏").click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.mouse.move(10, 60);
  await verifyProgressLayout();
  await page.screenshot({ path: join(output, "collaboration-progress-480-dark.png") });
  await page.setViewportSize({ width: 1440, height: 940 });
  await button("展开侧边栏").click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  const openingMessages = await page.evaluate(() =>
    JSON.stringify(window.__qa.hub.getState().sessions[0].messages),
  );
  const openingDraft = await page
    .locator('.conversation [contenteditable="true"]')
    .last()
    .innerText();
  await button("查看协作").press("Enter");
  const fullWorkbench = page.locator(".app-tools:not(.is-floating)");
  await fullWorkbench.waitFor({ state: "visible" });
  await page.frameLocator('iframe[title="团队执行台"]').getByTestId("console-view-roles").waitFor();
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "workspace-qa");
  assert.equal(
    await page.locator('.conversation [contenteditable="true"]').last().innerText(),
    openingDraft,
  );
  assert.equal(
    await page.evaluate(() =>
      window.__qa.dock
        .getState()
        .tabs.some(
          (tab) => tab.pluginId === "lumo.team-console" && tab.sessionId === "workspace-qa",
        ),
    ),
    true,
  );
  assert.equal(
    await page.evaluate(() => JSON.stringify(window.__qa.hub.getState().sessions[0].messages)),
    openingMessages,
  );
  await page.mouse.move(10, 60);
  await button("查看协作").blur();
  await verifyProgressLayout();
  await page.screenshot({
    path: join(output, "inline-collaboration-opens-original-workbench.png"),
  });
  await page.evaluate(() =>
    window.__qa.hub.setState({ plugins: [], tool: null, pluginId: "", pluginSurface: "" }),
  );
  checks.push(
    "inline-collaboration-opens-full-existing-workbench-with-draft-and-session",
    "compact-progress-aligns-indicators-and-offers-one-detail-entry",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      { ok: true, checks, widths: [1440, 480], themes: ["light", "dark"], errors },
      null,
      2,
    ),
  );
  console.log(`Collaboration workspace UI verified: ${output}`);
}

try {
  await verifyWorkspace();
} catch (error) {
  console.error({
    errors,
    calls: await page.evaluate(() => window.__calls.slice(-20)),
    lastReadBlock: await page.evaluate(() => window.__lastReadBlock),
    body: (await page.locator("body").innerText()).slice(-7000),
  });
  await page.screenshot({ path: join(output, "failure.png") });
  throw error;
} finally {
  await browser.close();
  server.close();
}
