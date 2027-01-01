import { verifyHeavyConversationPerformance } from "./lib/verify-heavy-conversation-performance.mjs";
import { verifyNovember20Fixes } from "./lib/verify-november20-fixes.mjs";
import { verifyLocalShapePerformance } from "./lib/verify-local-shape-performance.mjs";
import { verifySessionTitles } from "./lib/verify-session-titles.mjs";
import {
  verifyNovember19Fixes,
  verifySnapshotPerformance,
  verifyRoleDirectory,
  verifyBottomButton,
} from "./lib/verify-november19-fixes.mjs";
import { verifyConversationSwitchStability } from "./lib/verify-conversation-switch-stability.mjs";
import { verifyCollaborationBatch } from "./lib/verify-collaboration-batch.mjs";
import { verifyNovemberFixes } from "./lib/verify-november-fixes.mjs";
import { verifyInteractionPerformance } from "./lib/verify-interaction-performance.mjs";
import { verifyDesignReference } from "./lib/verify-design-reference.mjs";
import { verifyConversationScroll } from "./lib/verify-conversation-scroll.mjs";
import { verifyHistoryViewport } from "./lib/verify-history-viewport.mjs";
import { verifyConversationLayout } from "./lib/verify-conversation-layout.mjs";
import { verifyConversationTabLayout } from "./lib/verify-conversation-tab-layout.mjs";
import { verifyConversationTask } from "./lib/verify-conversation-task.mjs";
import { verifyMessageContextMenu } from "./lib/verify-message-context-menu.mjs";
import { verifyFilePreviewResize } from "./lib/verify-file-preview-resize.mjs";
import { verifySessionAssignment } from "./lib/verify-session-assignment.mjs";
import { profileConversationRender } from "./lib/profile-conversation-render.mjs";
import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { emptyCollaboration } from "@lumo/protocol/team-collaboration";
const previewImage = new PNG({ width: 1200, height: 800 });
previewImage.data.fill(160);
const previewPng = PNG.sync.write(previewImage).toString("base64");
const output = resolve(
  process.env.LUMO_CONVERSATION_QA_OUTPUT ||
    (process.env.LUMO_INTERACTION_PERF
      ? "work/interaction-performance/browser"
      : "work/deploy/conversation-fixes"),
);
const screenshot = resolve(
  process.env.LUMO_CONVERSATION_QA_SCREENSHOTS || "work/deploy/screenshots",
);
await mkdir(screenshot, { recursive: true });
const snapshot = {
  version: 1,
  agentStateVersion: 1,
  agents: [],
  profiles: [],
  roles: [],
  resources: [],
  plugins: [],
  workspaces: [{ id: "a", name: "项目 A", path: "/qa/a" }],
  sessions: [
    {
      id: "qa",
      name: "验收会话",
      workspaceId: "a",
      agentId: "codex",
      mode: "single",
      roleIds: [],
      profileId: "",
      nativeIds: {},
      messages: [],
      status: "idle",
      created: 1,
    },
  ],
  activeSession: "qa",
  activeWorkspace: "a",
  page: "workbench",
  petEnabled: false,
};
const conversationTaskDemo = {
  id: "conversation-task-demo",
  title: "优化会话中的任务跟进体验",
  instruction:
    "在当前会话中查看任务详情、核对交付并跟进修改。右侧工具窗口打开后，保留左侧的阅读位置。",
  note: "完成后请核对明暗主题、窄面板和持续输出时的表现。",
  workspaceId: "a",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
  revision: 1,
  state: "started",
  stage: "review",
  executionStatus: "completed",
  executionLinked: true,
  sessionId: "qa",
  runId: "task-demo-run",
  projectRequired: false,
  requiredParameters: [],
  createdAt: 1797418800000,
  updatedAt: 1797418800000,
  reviews: [],
  resources: [],
  source: {
    kind: "manual",
    id: "task-demo-source",
    name: "当前会话",
    eventId: "",
    sessionId: "qa",
    evidence: "用户希望在会话中查看、管理和跟进关联任务。",
  },
};
const buildFixture = process.env.LUMO_CONVERSATION_QA_SKIP_BUILD ? async () => {} : build;
await buildFixture({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: {
    outDir: output,
    emptyOutDir: true,
    ...(process.env.LUMO_RENDER_PROFILE === "1" ? { minify: false } : {}),
  },
  plugins: [
    {
      name: "conversation-native-fixtures",
      enforce: "pre",
      resolveId(source, importer) {
        if (/(?:^|\/)bridge$/.test(source) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
        if (source === "@tauri-apps/api/event") return "\0qa-events";
        if (source === "@tauri-apps/api/window") return "\0qa-window";
        if (source === "@tauri-apps/api/webview") return "\0qa-webview";
      },
      load(id) {
        if (id === "\0qa-events")
          return `export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=emit;`;
        if (id === "\0qa-webview")
          return `export const getCurrentWebview=()=>({onDragDropEvent:async fn=>{window.__qaNativeDrop=fn;return()=>{delete window.__qaNativeDrop;}}});`;
        if (id === "\0qa-window")
          return `export const getCurrentWindow=()=>({onDragDropEvent:async fn=>{window.__qaNativeDrop=fn;return()=>{delete window.__qaNativeDrop;}},startDragging:async()=>{},minimize:async()=>{},toggleMaximize:async()=>{},hide:async()=>{}});`;
        if (id !== "\0qa-bridge") return;
        return `export const desktop=true;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=v=>new Date(v).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>window.__pickedDirectory||null;export const chooseFile=async()=>window.__pickedFile||null;
const snapshot=${JSON.stringify(snapshot)};window.__calls=[];
const assignmentEvents = [];
window.__recordAssignmentEvent = (commandId, sessionId, kind, data, at) => {
  assignmentEvents.push({ sequence: assignmentEvents.length + 1, commandId, sessionId, kind, data, at });
};
export async function call(command,args={}){
 window.__calls.push({command,args});
 if(command==='task_inbox_list'){const items=window.__qaTaskItems||[];return {items:structuredClone(items),total:items.length,counts:{pending:items.filter(i=>i.state==='pending').length,started:items.filter(i=>i.state==='started').length,dismissed:0}};}
 if(command==='task_inbox_get'){
   if(window.__qaTaskGetError)throw Error(window.__qaTaskGetError);
   const item=structuredClone((window.__qaTaskItems||[]).find(i=>i.id===args.id));
   if(window.__qaTaskDelay)await new Promise(r=>setTimeout(r,window.__qaTaskDelay));
   if(!item)throw Error('任务不存在或已移除');return item;
 }
 if(command==='task_inbox_resources')return {resources:[]};
 if(command==='task_inbox_from_session'){
   const existing=(window.__qaTaskItems||[]).find(item=>item.id===args.proposal.idempotencyKey);
   if(existing)return structuredClone(existing);
   const item={...args.proposal.draft,id:args.proposal.idempotencyKey,revision:1,state:'pending',stage:'ready',createdAt:Date.now(),updatedAt:Date.now(),projectRequired:false,requiredParameters:[],source:{kind:'agent',id:'session:'+args.sessionId,name:'来源会话',sessionId:args.sessionId,eventId:args.messageId}};
   window.__qaTaskItems=[...(window.__qaTaskItems||[]),item];
   return structuredClone(item);
 }
 if(command==='task_inbox_timeline')return {entries:[],before:null};
 if(command==='session_deliveries')return {
   resources:args.sessionId==='resource-manual'?[{key:'requirements/qa',pluginId:'requirements',pluginName:'需求',kind:'requirement',id:'qa',title:'补充资料需求',association:'session'}]:[],
   errors:[],
 };
 if(command==='task_inbox_action'||command==='task_inbox_update'){
   const request=args.request||args;const item=window.__qaTaskItems.find(i=>i.id===request.id);
   if(request.revision!==item.revision)throw Error('任务已更新，请刷新后重试');
   if (['accept', 'rework'].includes(request.action) && (request.runId !== item.runId || item.stage !== 'review'))
     throw Error('本轮执行已变更，请重新确认。');
   Object.assign(item,request.draft||{},{revision:item.revision+1,updatedAt:Date.now()});
   if (request.action === 'accept') {
     item.stage = 'done';
     item.reviews.push({id: crypto.randomUUID(), verdict: 'accept', note: '交付已确认。', runId: request.runId, at: Date.now()});
   }
   if (request.action === 'rework') {
     Object.assign(item, {stage: 'running', executionStatus: 'running', runId: 'task-demo-rework-run'});
     item.reviews.push({id: crypto.randomUUID(), verdict: 'rework', note: request.note, runId: request.runId, at: Date.now()});
     const hub = window.__qa.hub.getState();
     const user = {
       id: 'task-demo-rework-note', role: 'user', name: '你', time: Date.now(),
       blocks: [{id: 'task-demo-rework-text', type: 'text', text: request.note}],
     };
     const assistant = {
       id: 'task-demo-rework-reply', role: 'assistant', name: 'Codex', time: Date.now(),
       status: 'running', runId: item.runId, blocks: [],
     };
     hub.update({sessions: hub.sessions.map((session) =>
       session.id === item.sessionId
         ? {...session, status: 'running', messages: [...session.messages, user, assistant]}
         : session,
     )});
   }
   return structuredClone(item);
 }
 if(command==='save_state'&&window.__qaSaveDelay){window.__qaSaveCount=(window.__qaSaveCount||0)+1;await new Promise(r=>setTimeout(r,window.__qaSaveDelay));return;}
 if(command==='plugin_design'&&window.__qaDesign){if(args.action==='list')return [window.__qaDesign];if(args.action==='get')return window.__qaDesign;throw Error('Unexpected design action '+args.action);}
 if(command==='mcp_inspect')throw Error('QA 离线服务：连接不可用');
 if(command==='inspect_attachment_path')return {path:args.path,directory:args.path.endsWith('/folder')};
 if(command==='import_attachment')return {id:crypto.randomUUID(),name:args.name,path:'/fixture/'+args.name,mime:'text/plain',size:10};
 if(command==='import_attachment_path')return {id:crypto.randomUUID(),name:args.path.split('/').pop(),path:args.path,mime:'text/plain',size:10};
 if(command==='list_session_artifacts')return args.paths.map(path=>({path}));
 if(command==='search_workspace_files')return [{name:'方案.html',path:'.lumo/sessions/test/artifacts/方案.html',directory:false}];
 if(command==='search_project_files')return [{id:'directory:/qa/a/folder',name:'folder/',kind:'directory',description:'/qa/a/folder'}];
 if(command==='load_state'){
    const value=structuredClone(snapshot);
    if(location.search.includes('conversation-task-demo')){
      window.__qaTaskItems=[${JSON.stringify(conversationTaskDemo)}];
      value.sessions[0].status='completed';
      value.sessions[0].messages=Array.from({length:41},(_,index)=>({id:'task-demo-message-'+index,role:index%2?'user':'assistant',name:index%2?'你':'Codex',time:1797418800000+index,status:'completed',runId:'task-demo-run',blocks:[{id:'task-demo-text-'+index,type:'text',text:index===40?'已完成任务详情整合，可在右侧查看任务目标和关联资源。':'消息 '+index+'\\n\\n'+('会话与任务共同保留当前工作上下文。').repeat(22)}]}));
    }
    if(location.search.includes('artifact-demo')){
      const make=(id,role,text,runId)=>({id,role,name:role==='user'?'你':'Agent',time:Date.now(),status:'completed',runId,blocks:[{id:id+'-text',type:'text',text}]});
      value.sessions[0].messages=[make('demo-user-a','user','整理最初的设计方案'),make('demo-a','assistant','[最初方案](first.md)','demo-run-a'),make('demo-user-b','user','完善方案并交付审查说明'),make('demo-b','assistant','[完善方案](second.md) [审查说明](review.md)','demo-run-b')];
      value.sessions[0].status='completed';
      window.__qaArtifactTexts={'first.md':'# 第一轮方案\\n\\n这是第一轮的产物。','second.md':'# 第二轮方案\\n\\n这是第二轮的第一个产物。','review.md':'# 第二轮审查\\n\\n这是第二轮的另一个产物。'};
    }
    return value;
   }
 if(command==='host_event_head')return assignmentEvents.length;
 if(command==='host_event_replay'){
   const events = assignmentEvents.slice(args.cursor || 0, (args.cursor || 0) + (args.limit || 100));
   const nextCursor = events.at(-1)?.sequence ?? (args.cursor || 0);
   return {events,nextCursor,snapshotRequired:false,hasMore:nextCursor<assignmentEvents.length};
 }
   if(command==='host_team_list'||command==='host_execution_list'||command==='notification_channels'||command==='task_inbox_summary_list')return [];
 if(command==='team_collaboration_state')return ${JSON.stringify(emptyCollaboration())};
 if(command==='host_queue_snapshot')return {entries:[],sessions:[]};
 if(command==='host_command_receipt')return window.__roleSiteReceipt?.commandId===args.commandId ? window.__roleSiteReceipt : null;
 if(command==='claim_onboarding')return false;
 if(command==='detect_agents')return args.agents.map(a=>({id:a.id,installed:['codex','cursor','claude'].includes(a.id)}));
 if(command==='library_directory')return '/qa/library';
 if(command==='terminal_open')return {bytes:[],start:0,end:0};
 if(command==='message_file_directory')return args.target.cwd+'/src';
 if(['terminal_list','task_checkpoint_restores','task_checkpoint_seed_pending','read_codex_subagents'].includes(command))return [];
 if(command==='scan_resources')return structuredClone(window.__qaScannedResources?.filter(resource=>resource.path.startsWith(args.cwd+'/'))||[]);
 if(command==='agent_commands'||command==='detect_project_apps')return [];
 if(command==='load_model_key')return 'qa-saved-model-key';
 if(command==='discover_agent_models') {await new Promise(r=>setTimeout(r,200));return args.agent.id==='codex'?[{id:'model-a',name:'模型 A',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],defaultReasoningEffort:'high'}]:[{id:'auto',name:'自动',isDefault:true},{id:'model-b',name:'模型 B'}];}
 if(command==='workspace_target')return {path:'/qa/files',filePath:args.path,name:args.path.split('/').pop()};
 if(command==='prepare_project')return {...args,path:args.roots[0]?.path||'',filePath:args.roots[0]?.filePath,homePath:'/qa/projects/'+args.id};
 if(command==='project_git_info')return {repository:true,branch:'main'};
 if(command==='open_chat_image_preview'&&args.attachmentId==='menu-image')
   return {id:'menu-image-preview',url:'data:image/png;base64,'+${JSON.stringify(previewPng)}};
 if(command==='read_chat_attachment'){const text=window.__qaSourceTexts?.[args.attachmentId] || '# 上传资料\\n\\n用户上传的文件。';return {data:btoa(Array.from(new TextEncoder().encode(text),b=>String.fromCharCode(b)).join(''))};}
 if(command==='read_preview_asset'){const text=window.__qaArtifactTexts?.[args.path] || 'File content: '+args.path;return {data:btoa(Array.from(new TextEncoder().encode(text),b=>String.fromCharCode(b)).join(''))};}
 if(command==='read_tool_image')return {data:${JSON.stringify(previewPng)},mime:'image/png'};
 if(command==='git_changes'||command==='git_change_baseline')return {repository:true,branch:'main',files:window.__changed?[{path:'src/main.ts',status:'M',additions:7,deletions:1,fingerprint:'after'}]:[]};
 if(command==='list_workspace_files')return args.path==='src'?[{name:'main.ts',path:'src/main.ts',directory:false}]:[{name:'src',path:'src',directory:true}];
 if(command==='file_preview_access')return {editable:true};if(['read_workspace_file','read_preview_file'].includes(command))return window.__qaArtifactTexts?.[args.path] || 'export const answer = 42;\\n';
 if(command==='open_html_preview'&&args.path==='resize-preview.html')return {id:'resize-preview',url:location.origin+'/resize-preview.html'};
 if(command==='close_html_preview')return;
 if(command==='git_file_original')return 'export const answer = 1;\\n';
 if(command==='client_update_check')return {phase:'latest',currentVersion:'0.1.13',downloaded:0};
 if(command==='steer_agent'){if(window.__steerUnsupported)throw Error('unsupported');return;}
 if(command==='stop_agent'){setTimeout(()=>window.__qa.event({sessionId:'qa',runId:args.runId,kind:'done',data:{status:'cancelled'}}),20);return;}
 if(command==='run_agent'){
  window.__request=args.request;
  if(window.__goalAuto){const turn=window.__goalTurns=(window.__goalTurns||0)+1;setTimeout(()=>{window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'text',data:{id:'answer',text:turn===1?'第一轮已实现，继续验证。':'验收通过。\\n<lumo-goal>complete</lumo-goal>'}});window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'done',data:{status:'completed'}});},40);return;}
  if(window.__autoComplete)setTimeout(()=>{window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'text',data:{id:'answer',text:'执行完成'}});window.__qa.event({sessionId:args.request.sessionId,runId:args.request.runId,kind:'done',data:{status:'completed'}});},60);
  return;
 }
 return null;
}
export const callWithProgress=async(command,args,onProgress)=>call(command,args);
`;
      },
      transform(code, id) {
        if (
          process.env.LUMO_STREAM_BASELINE &&
          id === resolve("apps/desktop/src/components/MessageMarkdown.tsx")
        )
          return readFileSync(process.env.LUMO_STREAM_BASELINE, "utf8");
        if (process.env.LUMO_INTERACTION_PERF) {
          if (process.env.LUMO_INTERACTION_PERF === "before") {
            if (id.endsWith("/App.tsx"))
              code = code.replace(
                /const s = useHub\(useShallow\(state => \(\{[\s\S]*?\}\)\)\);/,
                "const s = useHub();",
              );
            if (id.endsWith("/Management.tsx"))
              code = code.replace(
                /const s = useHub\(useShallow\(state => \(\{roles:state.roles,agents:state.agents,detections:state.detections[^\n]*?\}\)\)\)/g,
                "const s = useHub()",
              );
          }
          if (id.endsWith("/CompanionScene.tsx"))
            code = code
              .replace(
                'import { call, desktop } from "../lib/bridge";',
                'import { call } from "../lib/bridge"; const desktop = false;',
              )
              .replace(
                "renderer.render(scene, camera);",
                "window.__perfFrames = (window.__perfFrames || 0) + 1; renderer.render(scene, camera);",
              );
          for (const name of ["App", "Conversation", "Roles", "RoleForm", "SessionList"]) {
            const marker =
              name === "App"
                ? "  const [feedback,"
                : name === "Conversation"
                  ? "  const s = useHub("
                  : name === "Roles"
                    ? '  const [query, setQuery] = useState("");\n  const [group,'
                    : name === "RoleForm"
                      ? "  const [form, setForm] = useState(role);"
                      : "  const [collapsed,";
            if (
              id.endsWith(
                "/" + (name === "Roles" || name === "RoleForm" ? "Management" : name) + ".tsx",
              )
            ) {
              code = code.replace(
                marker,
                `  window.__perfRenders ||= {}; window.__perfRenders.${name} = (window.__perfRenders.${name} || 0) + 1;\n` +
                  marker,
              );
            }
          }
        }
        if (
          process.env.LUMO_DESIGN_REFERENCE_QA === "1" &&
          id === resolve("apps/desktop/src/components/PluginHost.tsx")
        )
          return code.replace(
            'import { call, desktop, errorText } from "../lib/bridge";',
            'import { call, errorText } from "../lib/bridge"; const desktop = false;',
          );
        if (id === resolve("apps/desktop/src/main.tsx"))
          return (
            code +
            `\nObject.defineProperty(window,'Notification',{configurable:true,value:Object.assign(function(){},{permission:'denied',requestPermission:async()=> 'denied'})});\nimport{useHub,handleEvent,syncHostEvents}from'./lib/store';import{encodeSnapshot}from'./lib/snapshot-encoding';import{revealHistoryMessage}from'./lib/message-focus';import{openToolActivity}from'./lib/tool-navigation';import{useToolDock}from'./lib/tool-dock';import{openArtifact}from'./lib/file-preview';import{useTheme}from'./lib/theme';import{useTaskInbox,refreshTaskInbox,requestSessionTask}from'./lib/task-inbox';window.__qa={theme:useTheme,hub:useHub,syncHostEvents,dock:useToolDock,encodeSnapshot,revealHistoryMessage,openArtifact,event:handleEvent,openToolActivity,inbox:useTaskInbox,refreshTaskInbox,requestSessionTask};`
          );
        return code;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    let path = resolve(output, "." + new URL(req.url, "http://localhost").pathname);
    if (path === resolve(output, "resize-preview.html")) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end('<!doctype html><main style="height:2400px"><h1>HTML 文件预览</h1></main>');
    }
    if (path === output) path = resolve(output, "index.html");
    if (!path.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(path)] ||
        "application/octet-stream",
    );
    res.end(await readFile(path));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
if (process.env.LUMO_CONVERSATION_QA_SERVE) {
  console.log(`Conversation preview: http://127.0.0.1:${server.address().port}`);
  await new Promise((done) => process.once("SIGINT", done));
  server.close();
  process.exit(0);
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
let page;
let verified = false;
try {
  page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("QA_PAGE_ERROR", e.stack);
  });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("lumo.telemetry", "false");
    } catch {
      /* opaque plugin sandbox */
    }
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("textbox", { name: "任务输入", exact: true }).waitFor();
  await page.waitForFunction(
    () => window.__qa.hub.getState().ready && window.__qa.hub.getState().detections.length,
  );
  if (process.env.LUMO_FILE_PREVIEW_RESIZE_QA === "1") {
    await verifyFilePreviewResize(page);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_HISTORY_VIEWPORT_QA === "1") {
    await verifyHistoryViewport(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_SESSION_ASSIGNMENT_QA === "1") {
    await verifySessionAssignment(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_CONVERSATION_TASK_QA === "1") {
    await verifyConversationTask(page, screenshot, `http://127.0.0.1:${server.address().port}`);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_MESSAGE_CONTEXT_MENU_QA === "1") {
    await verifyMessageContextMenu(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_TITLE_QA) {
    await verifySessionTitles(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_LOCAL_SHAPE_PERF) {
    await verifyLocalShapePerformance(page, screenshot, process.env.LUMO_LOCAL_SHAPE_PERF);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_NOV20_QA) {
    await verifyNovember20Fixes(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_BOTTOM_BUTTON_QA) {
    await verifyBottomButton(page);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_ROLE_DIRECTORY_QA) {
    await verifyRoleDirectory(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_NOV19_QA) {
    await verifyNovember19Fixes(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_SNAPSHOT_PERF) {
    await verifySnapshotPerformance(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_SWITCH_STABILITY) {
    await verifyConversationSwitchStability(page, screenshot, process.env.LUMO_SWITCH_STABILITY);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_HEAVY_PERF) {
    await verifyHeavyConversationPerformance(page, screenshot, process.env.LUMO_HEAVY_PERF);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_BATCH_QA === "1") {
    await verifyCollaborationBatch(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_NOVEMBER_FIXES_QA === "1") {
    await verifyNovemberFixes(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_INTERACTION_PERF) {
    await verifyInteractionPerformance(
      page,
      resolve("work/interaction-performance"),
      process.env.LUMO_INTERACTION_PERF,
    );
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_RENDER_PROFILE === "1") {
    await profileConversationRender(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_DESIGN_REFERENCE_QA === "1") {
    await verifyDesignReference(page, screenshot);
    assert.deepEqual(errors, []);
  } else if (["1", "overview"].includes(process.env.LUMO_TAB_LAYOUT_QA)) {
    await verifyConversationTabLayout(page, screenshot, {
      overviewOnly: process.env.LUMO_TAB_LAYOUT_QA === "overview",
    });
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_CONVERSATION_LAYOUT_QA === "1") {
    await verifyConversationLayout(page, screenshot);
    if (process.env.LUMO_SCROLL_QA === "1") {
      await page.evaluate(() => window.__qa.theme.getState().set({ mode: "light" }));
      await verifyConversationScroll(page, screenshot);
    }
    assert.deepEqual(errors, []);
  } else if (process.env.LUMO_SCROLL_QA === "1") {
    await verifyConversationScroll(page, screenshot);
    assert.deepEqual(errors, []);
  } else {
    const pass = (id, detail) => {
      results.push({ id, detail, passed: true });
      console.log("PASS", id, detail);
    };
    const reset = async () => {
      await page.evaluate(() => {
        window.__qa.dock.setState({ tabs: [], activeId: "" });
        const hub = window.__qa.hub;
        hub.getState().update({
          tool: null,
          activeSession: "qa",
          activeWorkspace: "a",
          sessions: [
            {
              id: "qa",
              name: "验收会话",
              workspaceId: "a",
              agentId: "codex",
              mode: "single",
              roleIds: [],
              profileId: "",
              nativeIds: {},
              messages: [],
              status: "idle",
              created: 1,
            },
          ],
        });
        window.__autoComplete = false;
        window.__changed = false;
        window.__steerUnsupported = false;
        window.__request = null;
        window.dispatchEvent(new CustomEvent("lumo:compose", { detail: "" }));
      });
      await page.waitForTimeout(80);
    };
    const inject = async (kind, data) =>
      page.evaluate(
        ({ kind, data }) =>
          window.__qa.event({
            sessionId: "qa",
            runId: window.__request.runId,
            kind,
            data,
          }),
        { kind, data },
      );
    const finish = async () => {
      await inject("done", { status: "completed" });
      await page.waitForTimeout(100);
    };
    const editor = () => page.getByRole("textbox", { name: "任务输入", exact: true });
    const compose = (type, data = "") =>
      editor().evaluate(
        (el, { type, data }) =>
          el.dispatchEvent(new CompositionEvent(type, { data, bubbles: true })),
        { type, data },
      );
    // 1: filenames are the selection control, without a duplicate label.
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        workspaces: [
          ...h.getState().workspaces,
          {
            id: "file",
            name: "notes.md",
            path: "/qa/files",
            filePath: "/qa/files/notes.md",
          },
        ],
        sessions: h.getState().sessions.map((t) => ({ ...t, workspaceId: "file" })),
        activeWorkspace: "file",
      });
    });
    assert.equal(await page.getByText("选择文件", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "项目：notes.md", exact: true }).click();
    await page.getByRole("button", { name: "更换项目…", exact: true }).click();
    const createProject = async (name) => {
      await page.getByRole("textbox", { name: "项目名称", exact: true }).fill(name);
      await page.getByRole("button", { name: "创建项目", exact: true }).click();
      await page.waitForFunction(
        (name) => window.__qa.hub.getState().workspaces.some((w) => w.name === name),
        name,
      );
    };
    await page.locator(".project-editor-drop").evaluate((node) => {
      const { x, y } = node.getBoundingClientRect();
      window.__qaNativeDrop({
        payload: { type: "drop", paths: ["/qa/files/new.md"], position: { x: x + 10, y: y + 10 } },
      });
    });
    await page.locator(".project-editor-roots").getByText("/qa/files").waitFor();
    await createProject("new.md");
    await page.getByRole("button", { name: "项目：new.md", exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => {
        const state = window.__qa.hub.getState();
        return state.workspaces.find((w) => w.id === state.sessions[0].workspaceId)?.filePath;
      }),
      "/qa/files/new.md",
    );
    pass(1, "通过文件名菜单更换文件，移除重复标签");
    // 2: controls share the same center line.
    const centers = await page.locator(".context-bar > button").evaluateAll((items) =>
      items
        .filter((e) => e.getBoundingClientRect().width)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return r.y + r.height / 2;
        }),
    );
    assert.ok(Math.max(...centers) - Math.min(...centers) < 2);
    pass(2, "上下文栏按钮垂直居中");
    await reset();
    // 3: registering B must leave current A untouched.
    await page.evaluate(() => {
      void window.__qa.hub.getState().addWorkspace();
    });
    await createProject("项目 B");
    assert.equal(
      await page.evaluate(() => window.__qa.hub.getState().sessions[0].workspaceId),
      "a",
    );
    assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "qa");
    pass(3, "新增项目不改写会话 A 的项目和活动会话");
    // 4/5: cache reuse and direct model selection for adapters without effort.
    await page.waitForTimeout(1100);
    await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
    await page.getByRole("option", { name: "Cursor", exact: true }).click();
    const trigger = page.getByRole("button", {
      name: "选择模型",
      exact: true,
    });
    await trigger.click();
    await page.getByRole("listbox", { name: "模型列表", exact: true }).waitFor();
    assert.equal(await page.getByRole("slider", { name: "思考深度" }).count(), 0);
    await page.getByRole("option", { name: "模型 B", exact: true }).click();
    const countBefore = await page.evaluate(
      () =>
        window.__calls.filter(
          (c) => c.command === "discover_agent_models" && c.args.agent.id === "cursor",
        ).length,
    );
    await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await page.waitForTimeout(100);
    await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
    await page.getByRole("option", { name: "Cursor", exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(
        () =>
          window.__calls.filter(
            (c) => c.command === "discover_agent_models" && c.args.agent.id === "cursor",
          ).length,
      ),
      countBefore,
    );
    assert.equal(await page.getByText("读取模型中…", { exact: true }).count(), 0);
    pass(4, "切换 Agent 复用模型缓存与请求，不阻塞默认模型");
    pass(5, "无思考深度能力时直接进入模型列表");
    await reset();
    // 6: active output follows bottom; user scrollback stays put until clicking.
    await editor().fill("滚动验收");
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    await inject("text", {
      id: "long",
      text: Array.from({ length: 90 }, (_, i) => `输出第 ${i} 行。`).join("\n\n"),
      delta: true,
    });
    await page.waitForTimeout(100);
    assert.ok(
      await page
        .locator(".conversation-scroll")
        .evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 45),
    );
    await page.locator(".conversation-scroll").hover();
    await page.mouse.wheel(0, -900);
    await page.waitForTimeout(120);
    const old = await page.locator(".conversation-scroll").evaluate((e) => e.scrollTop);
    await inject("text", { id: "long", text: "\n\n追加输出", delta: true });
    await page.waitForTimeout(100);
    assert.ok(
      Math.abs((await page.locator(".conversation-scroll").evaluate((e) => e.scrollTop)) - old) < 4,
    );
    const bottom = page.getByRole("button", {
      name: "滚动到最新消息",
      exact: true,
    });
    await bottom.waitFor();
    assert.equal(await bottom.locator(".scroll-working").isVisible(), true);
    await bottom.hover();
    assert.equal(await bottom.locator(".scroll-arrow").isVisible(), true);
    await bottom.click();
    assert.ok(
      await page
        .locator(".conversation-scroll")
        .evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 45),
    );
    pass(6, "输出自动跟随，上滚暂停，悬浮动画与点击回到底部");
    await finish();
    // 7: usage history remains available; unsupported balance queries do not run automatically.
    assert.equal(await page.getByRole("button", { name: "用量与额度", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "用量统计", exact: true }).count(), 1);
    assert.deepEqual(
      await page.evaluate(() =>
        window.__calls.filter((c) => c.command === "agent_quota").map((c) => c.args.agent.id),
      ),
      ["codex"],
    );
    pass(7, "保留用量统计入口，不自动查询不支持的额度");
    // 8: transport routing lines aren't assistant answer text.
    await reset();
    await editor().fill("路由验收");
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    await inject("text", {
      id: "route",
      text: "Auto routed to Grok 4.7\n这是实际回答。",
      delta: true,
    });
    await page.getByText("这是实际回答。", { exact: true }).waitFor();
    assert.equal(await page.getByText(/Auto routed to/).count(), 0);
    pass(8, "隐藏自动模型路由行，保留实际回答");
    // 9: float routes to the exact tool and exposes stdout/history.
    await inject("tool", {
      id: "old",
      name: "Read",
      input: { path: "src/main.ts" },
      output: "旧文件内容",
      status: "completed",
    });
    await inject("tool", {
      id: "shell",
      name: "Bash",
      input: { command: "npm test" },
      output: "测试命令的真实输出\n第二行",
      status: "completed",
    });
    await page.evaluate(() =>
      window.__qa.openToolActivity(
        "qa",
        window.__qa.hub.getState().sessions[0].messages.at(-1).id,
        "shell",
      ),
    );
    const target = page.locator('.tool-history details[data-tool-id="shell"]');
    await page.locator('.tool-history details[data-tool-id="shell"][open]').waitFor();
    assert.equal(await target.getAttribute("open"), "");
    assert.ok((await target.innerText()).includes("测试命令的真实输出"));
    assert.equal(await page.locator('[aria-label="终端执行历史"] details').count(), 1);
    pass(9, "浮窗定位具体工具、展开结果并保留执行历史");
    await finish();
    await page.screenshot({
      path: resolve(screenshot, "conversation-tools-fixed.png"),
    });
    // 10: holding/repeating navigation keys never inserts control characters.
    await reset();
    await editor().fill("中文 ABC 😀 任务");
    await editor().press("End");
    for (let i = 0; i < 35; i++) await page.keyboard.press("ArrowLeft");
    for (let i = 0; i < 35; i++) await page.keyboard.press("ArrowRight");
    assert.equal(await editor().textContent(), "中文 ABC 😀 任务");
    pass(10, "重复左右移动光标不修改内容，不产生替换字符");
    // 11: measured changes produce a clickable summary and real diff viewer.
    await reset();
    await editor().fill("文件变更验收");
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    await page.evaluate(() => (window.__changed = true));
    await inject("text", { id: "file-answer", text: "已修改 src/main.ts。" });
    await finish();
    await page.getByLabel("本次文件变更").waitFor();
    await page.getByRole("button", { name: /src\/main.ts.*\+7/ }).click();
    await page.locator(".monaco-diff-editor .line-delete").first().waitFor();
    await page.getByRole("tab", { name: "变更 1", exact: true, selected: true }).waitFor();
    pass(11, "实际变更汇总展示增删行，点击同步右侧列表及差异");
    await page.screenshot({
      path: resolve(screenshot, "conversation-changes-fixed.png"),
    });
    // 12: literal list prefix stays in the editor across parent rerenders.
    await reset();
    await editor().fill("");
    await editor().click();
    await page.keyboard.type("1. ");
    assert.equal(await editor().textContent(), "1. ");
    await page.keyboard.insertText("第一项");
    assert.equal(await editor().textContent(), "1. 第一项");
    pass(12, "输入有序列表前缀和空格不再清空内容");
    // 13/14: guidance segments and FIFO pending messages.
    await reset();
    await editor().fill("任务一");
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    await inject("text", { id: "same", text: "引导前输出", delta: true });
    const composerAction = page.locator(".composer .send-button");
    const originalAction = await composerAction.elementHandle();
    assert.equal(await composerAction.getAttribute("aria-label"), "停止任务");
    await editor().fill("   ");
    assert.equal(await composerAction.getAttribute("aria-label"), "停止任务");
    await editor().fill("任务二");
    assert.equal(await composerAction.count(), 1);
    assert.equal(await composerAction.getAttribute("aria-label"), "加入等待队列");
    assert.ok(await composerAction.evaluate((node, original) => node === original, originalAction));
    await editor().fill("");
    assert.equal(await composerAction.getAttribute("aria-label"), "停止任务");
    await editor().fill("任务二");
    await composerAction.click();
    await page.getByLabel("待执行消息").waitFor();
    await page.getByRole("button", { name: "停止任务", exact: true }).waitFor();
    await page.getByRole("button", { name: "立即发送", exact: true }).click();
    await page.waitForFunction(() =>
      window.__qa.hub
        .getState()
        .sessions[0].messages.some((m) => m.role === "user" && m.blocks[0].text === "任务二"),
    );
    const frozen = await page.evaluate(() =>
      structuredClone(window.__qa.hub.getState().sessions[0].messages[1]),
    );
    assert.equal(frozen.status, "completed");
    assert.equal(frozen.segmentClosed, true);
    assert.equal(await page.locator(".messages > .message").nth(1).locator(".spin").count(), 0);
    await inject("text", { id: "same", text: "引导后输出", delta: true });
    await inject("thought", { id: "later-thought", text: "后续思考" });
    await inject("tool", {
      id: "later-tool",
      tool: "shell",
      command: "echo later",
      output: "新执行结果",
      status: "completed",
    });
    assert.deepEqual(
      await page.evaluate(() => window.__qa.hub.getState().sessions[0].messages[1]),
      frozen,
    );
    const order = await page
      .locator(".messages > .message")
      .evaluateAll((items) => items.map((e) => e.textContent));
    assert.ok(order[1].includes("引导前输出"));
    assert.ok(order[2].includes("任务二"));
    assert.ok(order[3].includes("引导后输出"));
    assert.ok(!order[1].includes("引导后输出"));
    pass(13, "引导前后输出分段，新的用户消息不被前一段回复跨越");
    await editor().fill("排队自动执行");
    await editor().press("Enter");
    await page.evaluate(() => (window.__autoComplete = true));
    await finish();
    await page.waitForFunction(
      () =>
        window.__qa.hub.getState().sessions[0].status === "completed" &&
        !window.__qa.hub.getState().sessions[0].queuedMessages?.length,
    );
    // Goal additions use the native steering call without entering a pending queue.
    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h.getState().sessions.map((t) => ({
          ...t,
          execution: {
            id: "g",
            kind: "goal",
            objective: "持续目标",
            status: "active",
            createdAt: Date.now(),
            elapsedMs: 0,
            iterations: 0,
            native: true,
          },
        })),
      });
      void h.getState().send("开始目标");
    });
    await page.waitForFunction(() => !!window.__request);
    await editor().fill("目标即时引导");
    await editor().press("Enter");
    await page.waitForFunction(() =>
      window.__calls.some(
        (c) => c.command === "steer_agent" && c.args.text.includes("用户补充：\n目标即时引导"),
      ),
    );
    assert.equal(await page.getByLabel("待执行消息").count(), 0);
    await inject("goal", { status: "complete" });
    await finish();
    pass(14, "普通消息排队自动接续、可立即发送；目标补充直接引导");
    // A blocked goal clarification resumes the same execution identity instead
    // of falling through to a new ordinary conversation run.
    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h.getState().sessions.map((t) => ({
          ...t,
          execution: {
            id: "blocked-goal",
            kind: "goal",
            objective: "继续完成并验证目标",
            status: "blocked",
            detail: "需要补充信息或外部条件，处理后继续。",
            createdAt: Date.now(),
            elapsedMs: 100,
            iterations: 1,
            native: true,
          },
        })),
      });
      void h.getState().send("澄清：可以使用现有 Docker 环境继续验证");
    });
    await page.waitForFunction(
      () =>
        !!window.__request &&
        window.__request.prompt.includes("可以使用现有 Docker 环境继续验证") &&
        window.__qa.hub.getState().sessions[0].execution?.status === "active",
    );
    assert.equal(await page.evaluate(() => window.__qa.hub.getState().sessions.length), 1);
    await inject("goal", { status: "complete" });
    await finish();
    pass(15, "等待澄清的目标收到补充后沿用原目标和执行会话继续运行");
    // 16: preserve IME composition DOM instead of serializing on each letter.
    await reset();
    await editor().fill("");
    await editor().click();
    await compose("compositionstart", "");
    await page.keyboard.insertText("m");
    await page.keyboard.insertText("p");
    await page.keyboard.insertText("c");
    await compose("compositionend", "mpc");
    await page.keyboard.insertText(" next");
    assert.equal(await editor().textContent(), "mpc next");
    pass(16, "输入法组合输入转英文后字母保持连续");
    // Regressions reported on Nov 4. Exercise the production UI, including the
    // DOM composition shape that was absent from the earlier input test.
    await reset();
    await editor().fill("前文 ");
    await editor().press("End");
    await compose("compositionstart", "");
    await compose("compositionupdate", "mpc");
    await page.keyboard.insertText("m p c");
    await compose("compositionend", "");
    await page.waitForTimeout(90);
    assert.equal(await editor().textContent(), "前文 mpc");
    await page.keyboard.insertText(" hello world");
    assert.equal(await editor().textContent(), "前文 mpc hello world");
    await compose("compositionstart", "");
    await page.keyboard.insertText("中文");
    await compose("compositionend", "中文");
    await page.waitForTimeout(70);
    assert.equal(await editor().textContent(), "前文 mpc hello world中文");
    pass("N1", "组合范围中的 m p c 恢复 mpc；保留正常英文空格、中文和前文");

    await reset();
    await editor().fill("过程验收");
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    await inject("tool", {
      id: "terminal-one",
      name: "Bash",
      input: { command: "npm test" },
      output: "终端真实结果\nexit 0",
      status: "completed",
    });
    await inject("text", { id: "middle", text: "第一阶段完成" });
    await inject("tool", {
      id: "terminal-two",
      name: "Bash",
      input: { command: "npm run build" },
      status: "running",
    });
    const summaries = page.locator(".execution-summary");
    assert.equal(await summaries.count(), 2);
    assert.equal(await summaries.nth(0).locator(".process-toggle .spin").count(), 0);
    assert.equal(await summaries.nth(1).locator(".process-toggle .spin").count(), 1);
    assert.deepEqual(
      await page
        .locator(".process-toggle")
        .evaluateAll((items) => items.map((e) => e.getAttribute("aria-expanded"))),
      ["false", "false"],
    );
    pass("N9", "执行过程默认折叠，已完成阶段停止 loading，仅当前阶段继续");
    await page.evaluate(() =>
      window.__qa.openToolActivity(
        "qa",
        window.__qa.hub.getState().sessions[0].messages.at(-1).id,
        "terminal-two",
      ),
    );
    await page
      .locator('[aria-label="终端执行历史"] details[data-tool-id="terminal-two"][open]')
      .waitFor();
    await page
      .locator('[aria-label="终端执行历史"] details[data-tool-id="terminal-one"] summary')
      .click();
    await page.waitForFunction(() =>
      document.querySelector('[data-tool-id="terminal-one"]')?.innerText.includes("终端真实结果"),
    );
    pass("N2", "终端页包含命令执行历史、输出与浮窗精确定位");
    await finish();

    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      const t = h.getState().sessions[0];
      h.getState().update({
        sessions: [
          {
            ...t,
            status: "thinking",
            execution: {
              id: "queue-goal",
              kind: "goal",
              objective: "当前目标",
              status: "active",
              createdAt: Date.now(),
              elapsedMs: 0,
              iterations: 0,
            },
            queuedMessages: [
              {
                id: "q1",
                role: "user",
                name: "你",
                time: Date.now(),
                blocks: [{ id: "q1b", type: "text", text: "可编辑的任务" }],
              },
              {
                id: "q2",
                role: "user",
                name: "你",
                time: Date.now(),
                blocks: [{ id: "q2b", type: "text", text: "待删除任务" }],
              },
            ],
          },
        ],
      });
    });
    const positions = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return {
        goal: r(".execution-mode-bar").top,
        queue: r(".queue-tray").top,
        composer: r(".composer").top,
      };
    });
    assert.ok(positions.goal < positions.queue && positions.queue < positions.composer);
    await page.getByRole("button", { name: "可编辑的任务", exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('[aria-label="任务输入"]')?.textContent.includes("可编辑的任务"),
    );
    await editor().fill("修改后的任务");
    assert.equal(await editor().textContent(), "修改后的任务");
    await page
      .getByLabel("待执行消息")
      .filter({ hasText: "待删除任务" })
      .getByRole("button", { name: "移除", exact: true })
      .click();
    assert.equal(await page.getByLabel("待执行消息").count(), 0);
    // Immediate steering was exercised by check 14 with an actual active run.
    pass("N4", "目标、任务队列、输入框依次排列；任务可编辑、删除、立即引导");

    await reset();
    await page.evaluate(() => {
      window.__goalAuto = true;
      window.__goalTurns = 0;
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h.getState().sessions.map((t) => ({ ...t, agentId: "cursor" })),
      });
      void h.getState().send("/goal 自动实现并验证");
    });
    await page.waitForFunction(
      () =>
        window.__goalTurns === 2 &&
        !window.__qa.hub.getState().sessions[0].execution &&
        window.__qa.hub.getState().sessions[0].status === "completed",
    );
    assert.equal(await page.getByLabel("目标执行状态").count(), 0);
    await page.evaluate(() => (window.__goalAuto = false));
    pass("N3/N12", "无完成标记自动接续第二轮，完成后自动移除目标，无需确认");
    await reset();
    await page.evaluate(() => {
      window.__autoComplete = true;
      void window.__qa.hub.getState().send("/loop 10s 检查状态");
    });
    await page.waitForFunction(
      () => window.__qa.hub.getState().sessions[0].execution?.iterations === 1,
    );
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h
          .getState()
          .sessions.map((t) => ({ ...t, execution: { ...t.execution, nextRun: Date.now() - 1 } })),
      });
      void h.getState().tickExecutions();
    });
    await page.waitForFunction(
      () => window.__qa.hub.getState().sessions[0].execution?.iterations === 2,
    );
    await page.evaluate(() => window.__qa.hub.getState().controlExecution("qa", "clear"));
    pass("N3-loop", "循环任务到期自动执行，不重复启动，不等用户确认");

    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      const t = h.getState().sessions[0];
      h.getState().update({
        tool: "activity",
        sessions: [
          {
            ...t,
            messages: [
              {
                id: "image-msg",
                role: "assistant",
                name: "Codex",
                agentId: "codex",
                time: Date.now(),
                status: "completed",
                blocks: [
                  {
                    id: "image-view",
                    type: "tool",
                    title: "view_image",
                    text: JSON.stringify({ type: "imageView", path: "/tmp/real-image.png" }),
                    status: "completed",
                  },
                ],
              },
            ],
          },
        ],
      });
    });
    await page.locator('[data-tool-id="image-view"] summary').click();
    const image = page.locator(".tool-history .tool-image img");
    await image.waitFor();
    await page.waitForFunction(
      () => document.querySelector(".tool-history .tool-image img")?.naturalWidth === 1200,
    );
    assert.ok((await image.getAttribute("src")).startsWith("blob:"));
    const thumbnail = await image.boundingBox();
    assert.ok(thumbnail.width <= 160 && thumbnail.height <= 150);
    assert.equal(
      await page
        .locator('[data-tool-id="image-view"] pre, [data-tool-id="image-view"] figcaption')
        .count(),
      0,
    );
    await page.getByRole("button", { name: "查看大图：real-image.png", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "real-image.png", exact: true });
    await dialog.waitFor();
    const full = await dialog.locator("img").boundingBox();
    assert.ok(full.width > thumbnail.width && full.height > thumbnail.height);
    await page.screenshot({ path: resolve(screenshot, "image-preview-dialog.png") });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.evaluate(() => window.__qa.hub.getState().update({ tool: "" }));
    // The inline execution trace uses the same thumbnail, without raw image metadata.
    await page.locator(".process-toggle").click();
    const trace = page.locator(".execution-item.image");
    await trace.waitFor();
    assert.equal(await trace.locator("pre,figcaption").count(), 0);
    assert.ok((await trace.locator("img").boundingBox()).width <= 160);
    await trace.getByRole("button", { name: "查看大图：real-image.png", exact: true }).click();
    await dialog.waitFor();
    await page.getByRole("button", { name: "关闭图片预览", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.screenshot({ path: resolve(screenshot, "image-preview-thumbnail.png") });
    pass("N5", "1200×800图片默认缩略图≤160px；会话及历史无原始数据，点击大图、Escape及关闭均正常");

    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      const t = h.getState().sessions[0];
      h.getState().update({
        sessions: [
          {
            ...t,
            messages: [
              {
                id: "changes",
                role: "assistant",
                name: "Codex",
                agentId: "codex",
                time: Date.now(),
                status: "completed",
                blocks: [{ id: "change-text", type: "text", text: "已完成修改" }],
                fileChanges: Array.from({ length: 14 }, (_, i) => ({
                  path: `src/file-${i}.ts`,
                  status: "M",
                  additions: 2,
                  deletions: 1,
                })),
              },
            ],
          },
        ],
      });
    });
    if (await page.getByRole("complementary", { name: "会话执行概览" }).isVisible())
      await page.getByRole("button", { name: "执行概览浮窗" }).click();
    const changedFiles = page.locator(".message-changes .message-change-row");
    assert.equal(await changedFiles.count(), 3);
    await page.getByRole("button", { name: "再显示 11 个文件", exact: true }).click();
    assert.equal(await changedFiles.count(), 14);
    await page.getByRole("button", { name: "收起文件", exact: true }).click();
    assert.equal(await changedFiles.count(), 3);
    pass("N11", "文件变更默认3项，可展开全部并收起");
    await page.getByRole("button", { name: "查看变更", exact: true }).click();
    await page.locator(".monaco-diff-editor .line-delete").first().waitFor();
    await page.waitForFunction(() => {
      const viewer = document.querySelector(".workspace-viewer")?.getBoundingClientRect();
      const tree = document.querySelector(".workspace-file-sidebar")?.getBoundingClientRect();
      return viewer?.width && tree?.width && viewer.x < tree.x;
    });
    await page.screenshot({ path: resolve(screenshot, "nov4-file-viewer-light.png") });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      window.dispatchEvent(new Event("lumo:theme-change"));
    });
    await page.waitForFunction(() =>
      document.querySelector(".workspace-code-shell[data-color-mode=dark] .monaco-editor.vs-dark"),
    );
    await page.screenshot({ path: resolve(screenshot, "nov4-file-viewer-dark.png") });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      window.dispatchEvent(new Event("lumo:theme-change"));
    });
    pass("N6", "左侧代码差异、右侧列表；Monaco 语法与明暗主题切换正常");

    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        libraryRoot: "/qa/library",
        resources: [
          {
            id: "manual-rule",
            kind: "rule",
            name: "接口约定",
            path: "/qa/library/rules/api.md",
            enabled: true,
            content: "---\nlumoRuleMode: manual\n---\n\n必须验证参数",
          },
          {
            id: "skill-one",
            kind: "skill",
            name: "审查代码",
            path: "/qa/library/skills/review/SKILL.md",
            enabled: true,
            content: "检查边界条件",
          },
        ],
      });
    });
    await editor().fill("/接口");
    await page.getByRole("option", { name: /接口约定/ }).click();
    assert.equal(await editor().locator('[data-id="resource:manual-rule"]').count(), 1);
    await page.keyboard.insertText(" 继续 /审查");
    await page.getByRole("option", { name: /审查代码/ }).click();
    assert.equal(await editor().locator('[data-id="resource:skill-one"]').count(), 1);
    await page.getByRole("button", { name: "发送任务", exact: true }).click();
    await page.waitForFunction(() => !!window.__request);
    assert.ok(
      await page.evaluate(
        () =>
          JSON.stringify(window.__request).includes("必须验证参数") &&
          JSON.stringify(window.__request).includes("检查边界条件"),
      ),
    );
    await finish();
    pass("N7", "斜杠菜单引用技能和按需规则，实际请求携带对应执行正文");
    await page.evaluate(() => window.__qa.hub.getState().update({ page: "tools" }));
    await page.getByRole("button", { name: "规则", exact: true }).click();
    await page.getByRole("button", { name: "添加", exact: true }).click();
    await page.getByRole("textbox", { name: "规则名称", exact: true }).fill("场景规则");
    await page.getByRole("textbox", { name: "规则内容", exact: true }).fill("必须考虑无障碍");
    await page.getByRole("combobox", { name: "规则应用方式" }).click();
    await page.getByRole("option", { name: "特定场景", exact: true }).click();
    await page.getByLabel("界面设计", { exact: true }).check();
    await page.getByRole("textbox", { name: "规则匹配关键词" }).fill("可访问性");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(() =>
      window.__calls.some((c) => c.command === "create_resource" && c.args.name === "场景规则"),
    );
    const ruleSaved = await page.evaluate(
      () =>
        window.__calls.find((c) => c.command === "create_resource" && c.args.name === "场景规则")
          .args.content,
    );
    assert.ok(
      ruleSaved.includes("lumoRuleMode: scenario") &&
        ruleSaved.includes("ui") &&
        ruleSaved.includes("可访问性"),
    );
    pass("N8", "规则表单支持始终、按需、场景策略并保存场景及自定义关键词；注入策略另有单元测试");

    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      const base = h.getState().sessions[0];
      const messages = Array.from({ length: 180 }, (_, i) => ({
        id: "history-" + i,
        role: "assistant",
        name: "Codex",
        agentId: "codex",
        time: Date.now() + i,
        status: "completed",
        blocks: [
          {
            id: "text-" + i,
            type: "text",
            text: `历史消息 ${i}\n\n` + "这里是历史内容。".repeat(25),
          },
        ],
      }));
      h.getState().update({ page: "workbench", sessions: [{ ...base, messages }] });
    });
    await page.waitForTimeout(200);
    for (let n = 0; n < 8; n++) {
      await page.locator(".conversation-scroll").evaluate((e, n) => {
        e.scrollTop = n % 2 ? e.scrollHeight / 2 : 0;
      }, n);
      await page.waitForTimeout(30);
      const visible = await page.evaluate(() => {
        const r = document.querySelector(".conversation-scroll").getBoundingClientRect();
        return [...document.querySelectorAll(".messages .message")].filter((e) => {
          const b = e.getBoundingClientRect();
          return b.bottom > r.top && b.top < r.bottom && e.textContent.length > 20;
        }).length;
      });
      assert.ok(visible > 0, "滚动到历史区域时应有实际消息");
    }
    const bottomNew = page.getByRole("button", { name: "滚动到最新消息", exact: true });
    await bottomNew.waitFor();
    const background = await bottomNew.evaluate((e) => getComputedStyle(e).backgroundColor);
    assert.ok(background !== "rgba(0, 0, 0, 0)" && background !== "transparent");
    pass("N10/N13", "悬浮按钮背景不透明；180条长历史反复滚动有内容、未出现白屏");

    await page.evaluate(() => {
      const h = window.__qa.hub;
      const base = h.getState().sessions[0];
      h.getState().update({
        sessions: [
          base,
          { ...base, id: "qa-two", name: "第二个任务", messages: [], status: "idle" },
        ],
      });
      void h.getState().send("并发任务一", [], { sessionId: "qa" });
      void h.getState().send("并发任务二", [], { sessionId: "qa-two" });
      window.__switchTimes = [];
    });
    await page.waitForFunction(() =>
      window.__qa.hub.getState().sessions.every((t) => t.messages.some((m) => m.runId)),
    );
    await page.evaluate(() => {
      window.__streamTimer = setInterval(() => {
        const h = window.__qa.hub;
        for (const s of h.getState().sessions) {
          const m = s.messages.findLast((m) => m.runId);
          if (m)
            window.__qa.event({
              sessionId: s.id,
              runId: m.runId,
              kind: "text",
              data: { id: "stress", text: "高频输出。", delta: true },
            });
        }
      }, 20);
    });
    for (let i = 0; i < 12; i++) {
      const start = Date.now();
      await page.evaluate(
        (i) => window.__qa.hub.getState().update({ activeSession: i % 2 ? "qa" : "qa-two" }),
        i,
      );
      await page.getByRole("textbox", { name: "任务输入", exact: true }).fill("仍然可以输入 " + i);
      assert.ok(Date.now() - start < 1500, "并发输出不应阻塞会话切换和输入超过1.5秒");
    }
    await page.evaluate(() => {
      clearInterval(window.__streamTimer);
      for (const s of window.__qa.hub.getState().sessions) {
        for (const m of s.messages.filter((m) => m.runId && m.status === "thinking"))
          window.__qa.event({
            sessionId: s.id,
            runId: m.runId,
            kind: "done",
            data: { status: "completed" },
          });
      }
    });
    await page.waitForTimeout(120);
    pass("N14", "两个任务以每20ms持续输出时，12次会话切换与编辑均小于1.5秒，无卡死");

    await reset();
    const edge = await page.locator(".composer").evaluate((e) => ({
      border: getComputedStyle(e).borderColor,
      shadow: getComputedStyle(e).boxShadow,
    }));
    await page.getByRole("textbox", { name: "任务输入", exact: true }).focus();
    assert.equal(
      await page.locator(".composer").evaluate((e) => getComputedStyle(e).borderColor),
      edge.border,
    );
    assert.notEqual(edge.shadow, "none");
    await page.screenshot({ path: resolve(screenshot, "nov4-composer-floating.png") });
    pass("N15", "输入框细边框与柔和悬浮阴影，聚焦不加深边框");
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        page: "settings",
        profiles: [
          {
            id: "p-one",
            name: "中文模型",
            model: "alpha-v1",
            protocol: "auto",
            baseUrl: "https://example.test",
            hasKey: false,
          },
          {
            id: "p-two",
            name: "备用模型",
            model: "beta-v2",
            protocol: "auto",
            baseUrl: "https://example.test",
            hasKey: false,
          },
        ],
        roles: [
          { id: "r-one", name: "架构角色", agentId: "codex", profileId: "", identity: "架构设计" },
          { id: "r-two", name: "测试角色", agentId: "claude", profileId: "", identity: "质量验收" },
        ],
        resources: ["mcp", "skill", "rule", "knowledge"].flatMap((kind) => [
          {
            id: kind + "1",
            kind,
            name: kind + " Alpha",
            path: "/qa/library/" + kind + "/alpha",
            content: kind === "mcp" ? "{}" : "资源内容",
            enabled: true,
          },
          {
            id: kind + "2",
            kind,
            name: kind + " Beta",
            path: "/qa/library/" + kind + "/beta",
            content: kind === "mcp" ? "{}" : "资源内容",
            enabled: true,
          },
        ]),
      });
      window.__qaScannedResources = h.getState().resources;
    });
    for (const [tab, label, term, yes, no] of [
      ["Agents", "搜索 Agent", "CURSOR", "Cursor", "Claude Code"],
      ["模型", "搜索模型", "ALPHA", "中文模型", "备用模型"],
      ["团队角色", "搜索角色、职责或技能", "架构", "架构角色", "测试角色"],
      ["MCP 工具", "搜索全局MCP 工具", "alpha", "mcp Alpha", "mcp Beta"],
      ["Skills", "搜索全局Skills", "ALPHA", "skill Alpha", "skill Beta"],
      ["规则", "搜索全局规则", "alpha", "rule Alpha", "rule Beta"],
      ["知识库", "搜索全局知识库", "alpha", "knowledge Alpha", "knowledge Beta"],
    ]) {
      await page.locator(".settings-tabs").getByRole("button", { name: tab, exact: true }).click();
      const input = page.getByRole("searchbox", { name: label, exact: true });
      await input.fill(term);
      await page.locator(".settings-content").getByText(yes, { exact: true }).waitFor();
      assert.equal(
        await page.locator(".settings-content").getByText(no, { exact: true }).count(),
        0,
      );
      await input.fill("不存在的搜索xyz");
      assert.equal(
        await page.locator(".settings-content").getByText(yes, { exact: true }).count(),
        0,
      );
      await page.getByLabel("清除搜索", { exact: true }).click();
      await page.locator(".settings-content").getByText(no, { exact: true }).waitFor();
    }
    pass(
      "N16",
      "Agents、模型、角色、MCP、Skills、规则、知识库的搜索/大小写/空结果/清除恢复交互通过",
    );
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({ profiles: h.getState().profiles.map((p) => ({ ...p, hasKey: true })) });
    });
    await page.locator(".settings-tabs").getByRole("button", { name: "模型", exact: true }).click();
    await page.getByRole("button", { name: "编辑模型 中文模型", exact: true }).click();
    const secret = page.getByLabel("API Key", { exact: true });
    await page.getByLabel("API Key", { exact: true }).waitFor();
    await page.waitForFunction(
      (input) => input.value === "qa-saved-model-key",
      await secret.elementHandle(),
    );
    assert.equal(await secret.getAttribute("type"), "password");
    await page.getByRole("button", { name: "显示 API Key", exact: true }).click();
    assert.equal(await secret.getAttribute("type"), "text");
    await page.getByRole("button", { name: "隐藏 API Key", exact: true }).click();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: "编辑模型 中文模型", exact: true }).click();
    await page.waitForFunction(
      (input) => input.value === "qa-saved-model-key",
      await secret.elementHandle(),
    );
    assert.equal(await secret.getAttribute("type"), "password");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    pass("N21", "模型编辑按需读取已保存密钥、默认掩码、小眼睛切换，重开后恢复隐藏");

    await page.evaluate(() => window.__qa.hub.getState().update({ page: "workbench" }));
    await reset();
    await page.evaluate(() => {
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h.getState().sessions.map((s) => ({
          ...s,
          messages: [
            {
              id: "link-msg",
              role: "assistant",
              name: "Codex",
              time: Date.now(),
              status: "completed",
              blocks: [{ id: "link-text", type: "text", text: "服务地址：http://127.0.0.1:1430/" }],
            },
          ],
        })),
      });
    });
    await page.locator('.messages a[href="http://127.0.0.1:1430/"]').click();
    await page.waitForFunction(() =>
      window.__calls.some(
        (c) => c.command === "browser_open" && c.args.url === "http://127.0.0.1:1430/",
      ),
    );
    assert.equal(
      await page.getByLabel("浏览器地址", { exact: true }).inputValue(),
      "http://127.0.0.1:1430/",
    );
    pass("N17", "会话中的本地服务链接点击后直接打开工具浏览器并调用原生导航");
    // Multiple resource tabs preserve state and close only their own native resource.
    const pane = () => page.locator(".tool-pane:not([hidden])");
    const retryOriginal = await page.evaluate(() => {
      const h = window.__qa.hub;
      const original = h.getState().sessions.find((t) => t.id === "qa");
      h.getState().update({
        sessions: h.getState().sessions.map((t) =>
          t.id === "qa"
            ? {
                ...t,
                status: "completed",
                execution: undefined,
                teamRun: undefined,
                messages: [
                  {
                    id: "retry-user",
                    role: "user",
                    name: "你",
                    time: 100,
                    blocks: [{ id: "retry-text", type: "text", text: "RETRY_REQUEST_ONLY" }],
                    status: "error",
                  },
                  {
                    id: "retry-failed",
                    role: "assistant",
                    name: "Codex",
                    time: 101,
                    blocks: [],
                    status: "error",
                  },
                  {
                    id: "later-user",
                    role: "user",
                    name: "你",
                    time: 102,
                    blocks: [
                      { id: "later-text", type: "text", text: "FUTURE_REQUEST_MUST_NOT_REPLAY" },
                    ],
                  },
                  {
                    id: "later-answer",
                    role: "assistant",
                    name: "Codex",
                    time: 103,
                    blocks: [{ id: "later-reply", type: "text", text: "保留后续回答" }],
                    status: "completed",
                  },
                ],
              }
            : t,
        ),
      });
      window.__autoComplete = true;
      return original;
    });
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.__request?.prompt?.includes("RETRY_REQUEST_ONLY") &&
        window.__qa.hub.getState().sessions.find((t) => t.id === "qa").status === "completed",
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.__qa.hub
          .getState()
          .sessions.find((t) => t.id === "qa")
          .messages.filter((m) => m.role === "user")
          .map((m) => m.id),
      ),
      ["retry-user", "later-user"],
    );
    assert.ok(
      !(await page.evaluate(() => window.__request.prompt)).includes(
        "FUTURE_REQUEST_MUST_NOT_REPLAY",
      ),
    );
    assert.deepEqual(
      await page.evaluate(() =>
        window.__qa.hub
          .getState()
          .sessions.find((t) => t.id === "qa")
          .messages.slice(-2)
          .map((m) => m.id),
      ),
      ["later-user", "later-answer"],
    );
    assert.deepEqual(
      await page.evaluate(
        () => window.__qa.hub.getState().sessions.find((t) => t.id === "qa").nativeIds,
      ),
      {},
    );
    await page.evaluate((original) => {
      const h = window.__qa.hub;
      h.getState().update({
        sessions: h.getState().sessions.map((t) => (t.id === original.id ? original : t)),
      });
    }, retryOriginal);
    pass("N19", "点击重试在原消息处执行，不重复用户消息、不带入未来上下文、保留后续会话");
    await editor().fill("");
    await editor().click();
    await page.keyboard.insertText("/");
    await page.locator(".mention-popup").waitFor();
    await page.evaluate(() => window.__qa.hub.getState().update({ page: "settings" }));
    await page.locator(".mention-popup").waitFor({ state: "hidden" });
    await page.evaluate(() => window.__qa.hub.getState().update({ page: "workbench" }));
    assert.equal(await page.locator(".mention-popup").count(), 0);
    assert.equal(await editor().innerText(), "/");
    // Delete the dismissed trigger before starting a fresh command at the same position.
    await editor().click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    assert.equal((await editor().innerText()).trim(), "");
    await page.keyboard.type("/go");
    await page.locator(".mention-popup").waitFor();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".mention-popup").count(), 0);
    await editor().fill("");
    await page.locator(".permission-trigger").click();
    await page.locator(".permission-option").first().waitFor();
    await page.evaluate(() => window.__qa.hub.getState().update({ page: "settings" }));
    await page.locator(".permission-option").first().waitFor({ state: "hidden" });
    await page.evaluate(() => window.__qa.hub.getState().update({ page: "workbench" }));
    assert.equal(await page.locator(".permission-option").count(), 0);
    pass("N20", "命令建议与权限弹窗跨页面关闭，返回保留草稿且不会重新弹出");

    const createTab = async (name) => {
      const expand = page.getByRole("button", { name: "展开工具面板", exact: true });
      if (await expand.isVisible()) await expand.click();
      await page.getByRole("button", { name: "新建标签页", exact: true }).click();
      if (name !== "浏览器") await pane().getByRole("button", { name, exact: true }).click();
    };
    const browserA = await page.evaluate(() => window.__qa.dock.getState().activeId);
    await createTab("浏览器");
    await pane().getByLabel("浏览器地址", { exact: true }).fill("http://127.0.0.1:1431/");
    await pane().getByLabel("浏览器地址", { exact: true }).press("Enter");
    const browserB = await page.evaluate(() => window.__qa.dock.getState().activeId);
    assert.notEqual(browserA, browserB);
    const opened = await page.evaluate(() =>
      window.__calls.filter((c) => c.command === "browser_open").map((c) => c.args),
    );
    assert.notEqual(opened.at(-1).tabId, opened.at(-2).tabId);
    await page.getByRole("tab", { name: "127.0.0.1:1430", exact: true }).click();
    assert.equal(
      await pane().getByLabel("浏览器地址", { exact: true }).inputValue(),
      "http://127.0.0.1:1430/",
    );
    assert.equal(
      await page.evaluate(() => window.__calls.filter((c) => c.command === "browser_open").length),
      opened.length,
    );
    await page.getByRole("button", { name: "关闭标签页：127.0.0.1:1431", exact: true }).click();
    assert.equal(await page.getByRole("tab", { name: "127.0.0.1:1431", exact: true }).count(), 0);
    await page.waitForFunction(
      (id) => window.__calls.some((c) => c.command === "browser_close" && c.args.tabId === id),
      browserB,
    );
    // A newly opened browser tab exposes persisted recent sites below the address bar.
    await page.getByRole("button", { name: "关闭标签页：127.0.0.1:1430", exact: true }).click();
    await createTab("浏览器");
    await pane()
      .getByRole("region", { name: "最近打开的网站" })
      .getByRole("button", { name: /127\.0\.0\.1:1430/ })
      .waitFor();
    pass("N18-history", "浏览器新标签页显示历史打开过的网站，可再次打开");
    await page.evaluate(() => window.__qa.openArtifact("src/first.ts"));
    await page.getByRole("tab", { name: "first.ts", exact: true }).waitFor();
    await pane().locator(".workspace-file-editor:not([hidden]) .monaco-editor").waitFor();
    await pane()
      .locator(".workspace-file-editor:not([hidden]) .workspace-code .view-line")
      .first()
      .click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("未保存的第一份修改");
    await page.waitForFunction(() =>
      window.__qa.dock
        .getState()
        .tabs.some((t) => t.files?.some((f) => f.path === "src/first.ts" && f.dirty)),
    );
    await page.evaluate(() => window.__qa.openArtifact("src/second.ts"));
    await page.getByRole("tab", { name: "second.ts", exact: true }).waitFor();
    await pane().locator(".workspace-file-editor:not([hidden]) .monaco-editor").waitFor();
    const dirty = page
      .getByRole("button", { name: "关闭标签页：first.ts", exact: true })
      .getByRole("img", { name: "有未保存的修改" });
    await dirty.waitFor();
    await page.getByRole("tab", { name: "first.ts", exact: true }).click();
    await pane()
      .locator(".workspace-file-editor:not([hidden]) .workspace-code .view-line")
      .filter({ hasText: "未保存的第一份修改" })
      .waitFor();
    page.once("dialog", (d) => d.dismiss());
    await page.getByRole("button", { name: "关闭标签页：first.ts", exact: true }).click();
    assert.equal(await page.getByRole("tab", { name: "first.ts", exact: true }).count(), 1);
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "关闭标签页：first.ts", exact: true }).click();
    assert.equal(await page.getByRole("tab", { name: "first.ts", exact: true }).count(), 0);
    const before = await page.evaluate(
      () => window.__calls.filter((c) => c.command === "terminal_open").length,
    );
    await createTab("终端");
    await page.waitForFunction(
      (n) => window.__calls.filter((c) => c.command === "terminal_open").length === n + 1,
      before,
    );
    await createTab("终端");
    await page.waitForFunction(
      (n) => window.__calls.filter((c) => c.command === "terminal_open").length === n + 2,
      before,
    );
    const terminals = await page.evaluate(() =>
      window.__calls
        .filter((c) => c.command === "terminal_open")
        .slice(-2)
        .map((c) => c.args.id),
    );
    assert.notEqual(...terminals);
    await page.getByRole("tab", { name: "终端 1", exact: true }).click();
    assert.ok(
      !(await page.evaluate(
        (ids) =>
          window.__calls.some((c) => c.command === "terminal_close" && ids.includes(c.args.id)),
        terminals,
      )),
    );
    await page.getByRole("button", { name: "关闭标签页：终端 2", exact: true }).click();
    await page.waitForFunction(
      (id) => window.__calls.some((c) => c.command === "terminal_close" && c.args.id === id),
      terminals[1],
    );
    assert.ok(
      !(await page.evaluate(
        (id) => window.__calls.some((c) => c.command === "terminal_close" && c.args.id === id),
        terminals[0],
      )),
    );
    await page.getByRole("tab", { name: "新标签页", exact: true }).last().click();
    await page.screenshot({ path: resolve(screenshot, "tool-dock-multiple-tabs.png") });
    pass(
      "N18",
      "浏览器独立地址和资源销毁；两个文件保留未保存草稿、关闭确认；两个终端独立进程，切换不关闭、关闭只影响目标",
    );
    assert.deepEqual(errors, []);
    await page.screenshot({
      path: resolve(screenshot, "conversation-input-fixed.png"),
    });
    await writeFile(
      process.env.LUMO_CONVERSATION_QA_SCREENSHOTS
        ? resolve(screenshot, "conversation-fixes-browser.json")
        : "work/conversation-fixes-browser.json",
      JSON.stringify(
        {
          results,
          errors,
          environment: "Chrome + production App, native boundaries use deterministic fixtures",
        },
        null,
        2,
      ),
    );
    console.log("PASS all conversation acceptance checks");
  }
  verified = true;
} catch (error) {
  if (page) {
    await page.screenshot({
      path: resolve(screenshot, "conversation-fixes-failed.png"),
    });
    console.error((await page.locator("body").innerText()).slice(-5000));
    console.error(
      "QA_FAILURE_STATE",
      await page.evaluate(() => ({
        goalTurns: window.__goalTurns,
        sessions: window.__qa.hub.getState().sessions.map((s) => ({
          id: s.id,
          status: s.status,
          execution: s.execution,
          messages: s.messages.slice(-3),
        })),
      })),
    );
  }
  throw error;
} finally {
  await browser.close();
  if (verified && process.env.LUMO_CONVERSATION_QA_KEEP_SERVING === "1") {
    console.log(
      `QA verified; preview: http://127.0.0.1:${server.address().port}/?${process.env.LUMO_CONVERSATION_TASK_QA ? "conversation-task-demo" : "artifact-demo"}=1`,
    );
    await new Promise((done) => process.once("SIGINT", done));
  }
  server.close();
}
