import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = resolve(
  process.env.LUMO_VOICE_QA_OUTPUT ||
    ".lumo/sessions/bf922cb9-1e9a-45e6-93f0-5d6b56bb91be/artifacts/b53351da-c18c-48e8-b2cf-509aceadad18",
);
const port = Number(process.env.LUMO_VOICE_QA_PORT || 1439);
await mkdir(output, { recursive: true });
const source = `
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{App}from'./App';import{useHub}from'./lib/store';import{VoiceSurface,VoiceSettingsPanel}from'./components/VoiceInput';import{voice,useVoice,useVoiceOutput,closeVoice,startVoice,openVoice}from'./lib/voice';import{emptyVoice}from'./lib/voice-controller';import{writeVoiceDraft,readVoiceDraft}from'./lib/composer-draft';import{initializeTheme,useTheme}from'./lib/theme';import'./styles.less';import'./theme.less';import'./pet.less';import'./onboarding.less';import'./quick-starts.less';import'@lumo/ui/style.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();const requests=[];const notifications=[];
const target={sessionId:'voice-qa-chat',workspaceId:'voice-qa-project',name:'Lumo · 交互优化'};
const session={id:target.sessionId,name:target.name,created:Date.now(),workspaceId:target.workspaceId,agentId:'codex',profileId:'',permissionMode:'auto',roleIds:[],contextIds:[],nativeIds:{},mode:'single',status:'idle',messages:[{id:'a',role:'assistant',name:'Codex',time:Date.now(),blocks:[{id:'at',type:'text',text:'继续描述希望调整的交互细节，或者直接开始语音输入。'}]}]};
useHub.setState({ready:true,page:'workbench',activeSession:session.id,activeWorkspace:target.workspaceId,init:async()=>{},scan:async()=>{},notify:message=>notifications.push(message),sessions:[session],workspaces:[{id:target.workspaceId,name:'Lumo',path:'/example/Lumo'}],detections:[{id:'codex',installed:true}],plugins:[],resources:[],send:async(text,attachments,options)=>{if(window.__voiceQA?.reject)return;requests.push({text,attachments,sessionId:options?.sessionId,acceptedAt:performance.now()});const id=options?.clientMessageId||crypto.randomUUID();useHub.setState(s=>({sessions:s.sessions.map(item=>item.id===options?.sessionId?{...item,status:'thinking',messages:[...item.messages,{id,role:'user',name:'你',time:Date.now(),blocks:[{id:id+'t',type:'text',text}]}]}:item)}));options?.onAccepted?.();setTimeout(()=>useHub.setState(s=>({sessions:s.sessions.map(item=>item.id===options?.sessionId?{...item,status:'completed',messages:[...item.messages,{id:id+'reply',role:'assistant',name:'Codex',time:Date.now(),blocks:[{id:id+'replytext',type:'text',text:'已检查输入流程，正在整理修改结果。'}]}]}:item)})),600);}});
let partial='';let lastUtterance='';let manual=false;
window.__voiceQA={target,requests,notifications,start:async id=>{partial='';lastUtterance='';manual=false;setTimeout(()=>voice.receive({id,kind:'ready'}),100);['检查任务中心','检查任务中心的交互细节，','检查任务中心的交互细节，补齐相关测试。'].forEach((text,i)=>setTimeout(()=>{if(!manual&&voice.state.id===id&&voice.state.phase==='listening'){partial=text;voice.receive({id,kind:'partial',text})}},900*(i+1)))},stop:async(id,cancel)=>{if(!cancel)setTimeout(()=>voice.receive({id,kind:'final',text:partial,utterance:lastUtterance,confirmed:true}),220)},text:text=>{manual=true;partial=text;voice.receive({id:voice.state.id,kind:'partial',text})},utterance:text=>{manual=true;lastUtterance=text;partial=partial+(partial?'。':'')+text;voice.receive({id:voice.state.id,kind:'utterance',text:partial,utterance:text})},level:level=>voice.receive({id:voice.state.id,kind:"level",level}),state:()=>voice.state,draft:()=>readVoiceDraft(target.workspaceId,target.sessionId),seed:text=>writeVoiceDraft(target.workspaceId,target.sessionId,text),clear:()=>writeVoiceDraft(target.workspaceId,target.sessionId,''),theme:mode=>useTheme.getState().set({mode}),motion:mode=>document.documentElement.dataset.motion=mode};
function action(a){if(a==='cancel')void closeVoice();if(a==='stop')void voice.stop();if(a==='record')void voice.start(target,true);if(a==='send')void voice.requestSend();if(a.startsWith('edit:')){if(voice.state.phase==='idle')voice.open(target);voice.edit(a.slice(5))}}
function Demo(){const state=useVoice(s=>s.state);const output=useVoiceOutput(s=>s.output);const[scene,setScene]=useState('app');window.__voiceQA.scene=setScene;window.__voiceQA.background=async(platform='mac',automatic=false)=>{await closeVoice();setScene(platform);await openVoice(automatic?{workspaceId:'',name:'Lumo 管家'}:target,automatic)};return <><App initialOnboarding={false}/>{scene!=='app'&&<div className={'qa-desktop qa-'+scene}><div className='qa-menubar'><span>●  访达   文件   编辑   显示   前往   窗口   帮助</span><span>Wi-Fi   电量   星期四 14:30</span></div><div className='qa-desktop-note'>{scene==='mac'?'macOS 顶部与刘海结合位置示意':'Windows 屏幕下方快捷输入'}</div></div>}{scene==='mac'&&<div className='qa-notch'/>}{<div className={'qa-system qa-'+scene}><VoiceSurface output={scene==='app'?null:output} state={state.background?state:emptyVoice} platform={scene==='windows'?'windows':'mac'} safeTop={scene==='mac'?32:0} action={action}/></div>}<nav className='qa-controls' aria-label='演示场景'><button onClick={async()=>{await closeVoice();setScene('app')}}>会话内</button><button onClick={()=>window.__voiceQA.background('mac')}>macOS 顶部</button><button onClick={()=>window.__voiceQA.background('windows')}>Windows</button><span>交互演示 · 合成识别 · 刘海几何示意，无真实录音</span></nav><style>{'.qa-desktop{position:fixed;inset:0;z-index:2000;background:radial-gradient(ellipse at 70% 78%,#c6b4c9,transparent 60%),radial-gradient(ellipse at 20% 30%,#a9b7c8,transparent 58%),#707d92}.qa-menubar{height:32px;padding:0 20px;display:flex;align-items:center;justify-content:space-between;background:#ffffff3d;font:12px system-ui;color:#202737}.qa-notch{position:fixed;top:0;left:50%;transform:translateX(-50%);width:184px;height:32px;background:#000;border-radius:0 0 12px 12px;z-index:2200}.qa-desktop-note{position:absolute;left:40px;bottom:90px;color:#202737;font:14px system-ui}.qa-system{position:fixed;z-index:2100;width:420px;left:50%;transform:translateX(-50%)}.qa-system.qa-mac{top:0}.qa-system.qa-windows{bottom:48px}.qa-controls{position:fixed;left:20px;bottom:16px;z-index:2300;display:flex;gap:8px;align-items:center;background:#ffffffdf;padding:8px 10px;border-radius:10px;color:#46434b;font:11px system-ui}.qa-controls button{font:inherit;padding:4px 10px;border:1px solid #dedbe3;border-radius:5px;background:white;color:#312d38;cursor:pointer}.qa-controls span{padding:0 8px}.qa-windows .qa-menubar{display:none}'}</style></>}
createRoot(document.getElementById('root')).render(location.hash==='#voice-settings-qa'?<main style={{maxWidth:720,margin:'60px auto',padding:24}}><VoiceSettingsPanel/></main>:<Demo/>);
`;
const server = await createServer({
  root: resolve("apps/desktop"),
  cacheDir: resolve(process.env.LUMO_VOICE_QA_CACHE || "node_modules/.cache/voice-ui-vite"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [
    {
      name: "direct-voice-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "export const desktop = isLumoDesktop();",
            "export const desktop = false;",
          );
        if (id === resolve("apps/desktop/src/lib/voice.ts")) {
          const start = code.indexOf("  start: async (id) => {"),
            end = code.indexOf("  read: (target)", start);
          assert(start >= 0 && end > start);
          return (
            code.slice(0, start) +
            "  start: async id=>window.__voiceQA.start(id),\n  stop: async(id,cancel)=>window.__voiceQA.stop(id,cancel),\n" +
            code.slice(end)
          );
        }
      },
    },
  ],
});
await server.listen();
console.log("VOICE_QA_URL http://127.0.0.1:" + port);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    recordVideo: { dir: output, size: { width: 1440, height: 940 } },
  });
  const page = await context.newPage();
  const errors = [],
    checks = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const pause = (ms) => page.waitForTimeout(ms);
  try {
    await page.goto("http://127.0.0.1:" + port);
    await page.getByRole("button", { name: "语音输入", exact: true }).waitFor();
    await page.waitForLoadState("networkidle");
    await pause(1200);
    const mic = page
      .getByRole("button", { name: "语音输入", exact: true })
      .and(page.locator(":enabled"));
    const submit = page.getByRole("button", { name: "发送任务", exact: true });
    const mb = await mic.boundingBox(),
      sb = await submit.boundingBox();
    assert(Math.abs(mb.y - sb.y) < 4 && sb.x - mb.x < 60);
    checks.push("microphone beside existing bottom-right send");
    await mic.click();
    await page.getByRole("button", { name: "结束语音输入" }).waitFor();
    await page.evaluate(() => window.__voiceQA.text("检查任务中心"));
    await pause(300);
    assert((await page.locator(".tiptap").textContent()).includes("检查任务中心"));
    assert.equal(await page.locator(".voice-panel").count(), 0);
    await page.screenshot({ path: resolve(output, "01-inline-direct-dictation.png") });
    await page.evaluate(() => window.__voiceQA.text("检查任务中心，补齐相关测试。"));
    await pause(500);
    assert((await page.locator(".tiptap").textContent()).includes("补齐相关测试"));
    assert.equal((await page.locator(".tiptap").textContent()).match(/检查任务中心/g).length, 1);
    checks.push("live text and revisions go into existing composer; no separate panel");
    await page.getByRole("button", { name: "结束语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "idle");
    await page.locator(".tiptap").fill("检查任务中心，补齐相关测试，并保留原有操作。");
    await page.screenshot({ path: resolve(output, "02-inline-edit-existing-composer.png") });
    await submit.click();
    await page.waitForFunction(() => window.__voiceQA.requests.length === 1);
    checks.push("normal send uses existing submit pipeline");
    await mic.click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("先执行测试，再整理结果"));
    await pause(700);
    await page.evaluate(() => window.__voiceQA.utterance("Lumo，发送"));
    await page.waitForFunction(() => window.__voiceQA.requests.length === 2);
    assert(!(await page.evaluate(() => window.__voiceQA.requests[1].text.includes("Lumo"))));
    checks.push("spoken send waits for final text, strips command, uses original session");
    await page.screenshot({ path: resolve(output, "03-spoken-send-complete.png") });
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    const input = page.getByRole("textbox", { name: "快捷输入内容" });
    await input.waitFor();
    await pause(600);
    assert.equal(await page.locator(".voice-panel textarea").count(), 1);
    assert.equal(await page.locator(".voice-panel button").count(), 2);
    assert.equal(await page.locator(".voice-caption small").count(), 0);
    assert.equal(await page.evaluate(() => window.__voiceQA.state().phase), "listening");
    assert.equal(
      await page
        .locator(".voice-neon")
        .evaluate((el) => getComputedStyle(el, "::before").animationName),
      "voice-neon-orbit",
    );
    checks.push("background shortcut starts listening automatically with an orbiting neon edge");
    await page.screenshot({ path: resolve(output, "04-macos-notch-open-desktop.png") });
    const inputStyle = await input.evaluate((el) => {
      const style = getComputedStyle(el);
      return { border: style.border, background: style.backgroundColor, outline: style.outline };
    });
    await input.fill("识别错误，改成可执行的任务");
    await page.waitForFunction(() => window.__voiceQA.state().phase === "review");
    assert.equal(await input.inputValue(), "识别错误，改成可执行的任务");
    assert.deepEqual(
      await input.evaluate((el) => {
        const style = getComputedStyle(el);
        return { border: style.border, background: style.backgroundColor, outline: style.outline };
      }),
      inputStyle,
    );
    checks.push("live recognition text can be corrected inline without visible editor chrome");
    await page.locator(".voice-panel").getByRole("button", { name: "语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.locator(".voice-panel").getByRole("button", { name: "结束语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "review");
    assert.equal(
      await page
        .locator(".voice-neon")
        .evaluate((el) => getComputedStyle(el, "::before").animationName),
      "voice-neon-orbit",
    );
    checks.push("neon keeps orbiting while reviewing the draft");
    await input.fill("第一行任务\n第二行细节\n第三行补充\n第四行继续\n第五行保留");
    await pause(100);
    const longDraft = await input.evaluate((el) => ({
      height: el.clientHeight,
      scroll: el.scrollHeight,
    }));
    assert(longDraft.height <= 76 && longDraft.scroll > longDraft.height);
    checks.push("long drafts stay within three visible lines and scroll");
    await input.fill("检查 Lumo 的语音输入链路，补齐取消与重试测试。");
    await pause(500);
    await page.screenshot({ path: resolve(output, "05-macos-notch-typed-desktop.png") });
    await page.locator(".voice-panel").getByRole("button", { name: "发送消息" }).click();
    await page.waitForFunction(() => window.__voiceQA.requests.length === 3);
    checks.push("background uses one shared input and exactly two controls");
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("整理今天的修改，运行相关测试"));
    await pause(700);
    const panel = page.locator(".voice-panel");
    const size = await panel.boundingBox();
    assert(size.width <= 400 && size.height <= 145);
    checks.push("compact macOS panel fits within 400 by 145 CSS pixels");
    await page.screenshot({ path: resolve(output, "06-macos-notch-dictation-desktop.png") });
    const frames = [];
    for (let i = 0; i < 6; i++) {
      await page.evaluate(
        (level) => window.__voiceQA.level(level),
        [0.1, 0.45, 0.85, 0.6, 0.3, 0.7][i],
      );
      await pause(180);
      const file = "neon-normal-" + i + ".png";
      await panel.screenshot({ path: resolve(output, file), animations: "allow" });
      frames.push(file);
    }
    assert.equal(
      await panel.evaluate(
        (el) => getComputedStyle(el.querySelector(".voice-neon"), "::before").animationName,
      ),
      "voice-neon-orbit",
    );
    await page.evaluate(() => (document.documentElement.dataset.surface = "hidden"));
    assert.equal(
      await panel.evaluate(
        (el) => getComputedStyle(el.querySelector(".voice-neon"), "::before").animationName,
      ),
      "none",
    );
    await page.evaluate(() => delete document.documentElement.dataset.surface);
    checks.push("listening neon orbits only while visible");
    await page.evaluate(() => window.__voiceQA.motion("reduce"));
    await pause(120);
    assert.equal(
      await panel.evaluate(
        (el) => getComputedStyle(el.querySelector(".voice-neon"), "::before").animationName,
      ),
      "none",
    );
    for (let i = 0; i < 3; i++) {
      await panel.screenshot({
        path: resolve(output, "neon-reduced-" + i + ".png"),
        animations: "allow",
      });
      await pause(180);
    }
    await page.evaluate(() => window.__voiceQA.motion("system"));
    checks.push("reduced motion retains a static neon outline");
    await page.evaluate(() => window.__voiceQA.utterance("Lumo，发送"));
    await page.waitForFunction(() => window.__voiceQA.requests.length === 4);
    checks.push("background spoken send submits without extra confirmation");
    await page.getByRole("button", { name: "Windows", exact: true }).click();
    await input.waitFor();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.locator(".voice-panel").getByRole("button", { name: "结束语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "review");
    await pause(220);
    await input.fill("整理今天的修改，并生成变更说明。");
    await pause(400);
    await page.screenshot({ path: resolve(output, "07-windows-compact-input.png") });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.__voiceQA.state().phase === "idle");
    await page.getByRole("button", { name: "会话内", exact: true }).click();
    await page.evaluate(() => window.__voiceQA.clear());
    await mic.click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("正文中提到 Lumo 发送按钮的样式"));
    await page.getByRole("button", { name: "结束语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "idle");
    assert.equal(await page.evaluate(() => window.__voiceQA.requests.length), 4);
    checks.push("mentioning send in ordinary dictation never submits");
    await page.setViewportSize({ width: 1050, height: 700 });
    await page.evaluate(() => window.__voiceQA.motion("reduce"));
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    await input.waitFor();
    const metrics = await page.locator(".voice-panel").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: r.x,
        right: r.right,
        bottom: r.bottom,
        width: innerWidth,
        height: innerHeight,
        animation: getComputedStyle(el).animationName,
      };
    });
    assert(
      metrics.x >= 0 &&
        metrics.right <= metrics.width &&
        metrics.bottom <= metrics.height &&
        metrics.animation === "none",
    );
    checks.push("narrow layout and reduced motion");
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.locator(".voice-panel").getByRole("button", { name: "结束语音输入" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "review");
    await input.fill("后端未接受时应保留这段任务");
    await page.evaluate(() => (window.__voiceQA.reject = true));
    await page.locator(".voice-panel").getByRole("button", { name: "发送消息" }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "error");
    assert.equal(await page.evaluate(() => window.__voiceQA.draft()), "后端未接受时应保留这段任务");
    assert.equal(await page.evaluate(() => window.__voiceQA.requests.length), 4);
    assert.equal(
      await page.locator(".voice-panel .voice-error, .voice-panel [role=alert]").count(),
      0,
    );
    assert((await page.evaluate(() => window.__voiceQA.notifications)).length > 0);
    await page.screenshot({ path: resolve(output, "08-send-not-accepted.png") });
    checks.push("failed send retains draft, uses notifications, and adds no red error row");
    await page.evaluate(() => {
      window.__voiceQA.reject = false;
      window.__voiceQA.motion("system");
    });
    await page.keyboard.press("Escape");
    await pause(280);
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    await pause(650);
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => {
      const { id } = window.__voiceQA.state();
      import("/src/lib/voice.ts").then(({ voice }) =>
        voice.receive({ id, kind: "error", text: "麦克风未获许可，请检查系统设置。" }),
      );
    });
    await page.waitForFunction(() => window.__voiceQA.state().phase === "error");
    assert.equal(
      await page
        .locator(".voice-panel")
        .getByRole("button", { name: "打开麦克风设置", exact: true })
        .count(),
      1,
    );
    await page.screenshot({ path: resolve(output, "09-recognition-failure-clean.png") });
    checks.push(
      "microphone permission failure provides clear instructions and a direct settings button",
    );
    await page.keyboard.press("Escape");
    await pause(280);
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("检查输入流程并整理结果"));
    await page.evaluate(() => window.__voiceQA.utterance("确认发送"));
    await page.getByRole("region", { name: "Agent 输出" }).waitFor();
    await page
      .locator(".voice-activity-text")
      .getByText("已检查输入流程，正在整理修改结果。", { exact: true })
      .waitFor();
    await pause(100);
    await page.screenshot({ path: resolve(output, "14-overlay-agent-output.png") });
    assert.equal(await page.locator(".voice-panel").count(), 1);
    checks.push(
      "accepted background send keeps the popup visible and streams the original Agent reply",
    );
    await page.getByRole("button", { name: "收起浮窗", exact: true }).click();
    await page.locator(".voice-panel").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "macOS 顶部", exact: true }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => {
      const { id } = window.__voiceQA.state();
      import("/src/lib/voice.ts").then(({ voice }) =>
        voice.receive({
          id,
          kind: "error",
          text: "语音识别中断：Siri and Dictation are disabled。",
        }),
      );
    });
    await page.getByText("系统听写尚未开启", { exact: true }).waitFor();
    await page.getByRole("button", { name: "打开听写设置", exact: true }).waitFor();
    await pause(650);
    await page.screenshot({ path: resolve(output, "15-overlay-dictation-guidance.png") });
    checks.push("disabled dictation has Chinese instructions and a direct settings action");
    await page.keyboard.press("Escape");
    await pause(280);
    await page.getByRole("button", { name: "会话内", exact: true }).click();
    await page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      useHub.setState((s) => ({
        sessions: s.sessions.map((item) => ({ ...item, status: "thinking" })),
      }));
    });
    await page.getByRole("button", { name: "语音输入", exact: true }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => {
      window.__voiceQA.text("执行中继续补充要求");
      window.__voiceQA.level(0.8);
    });
    assert.equal(await page.locator(".voice-trigger .voice-meter i").count(), 5);
    await page.screenshot({ path: resolve(output, "16-running-session-dictation.png") });
    await page.evaluate(async () => {
      const { voice } = await import("/src/lib/voice.ts");
      voice.receive({ id: voice.state.id, kind: "error", text: "Siri and Dictation are disabled" });
    });
    await page.getByRole("button", { name: "打开听写设置", exact: true }).waitFor();
    await pause(200);
    await page.screenshot({ path: resolve(output, "18-foreground-permission-guidance.png") });
    await page.getByRole("button", { name: "关闭提示", exact: true }).click();
    checks.push("foreground permission guidance uses a persistent actionable notification");
    await page.keyboard.press("Escape");
    await page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      useHub.setState({ activeSession: "", activeWorkspace: "" });
    });
    await page.getByRole("button", { name: "语音输入", exact: true }).click();
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("未选项目的新会话也可以先语音输入"));
    assert((await page.locator(".tiptap:visible").textContent()).includes("未选项目的新会话"));
    await page.screenshot({ path: resolve(output, "17-empty-session-dictation.png") });
    await page.keyboard.press("Escape");
    await page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      useHub.setState({ activeSession: "voice-qa-chat", activeWorkspace: "voice-qa-project" });
    });
    checks.push(
      "voice dictation and its animated meter work during Agent execution and in an empty conversation with no project",
    );
    const motionSequences = {};
    const captureMotion = async (name, reduced, closing) => {
      await page.evaluate(() => window.__voiceQA.motion("reduce"));
      await page.keyboard.press("Escape");
      await pause(40);
      await page.evaluate(() => {
        window.__voiceQA.seed("检查今天的修改并运行测试。");
        window.__voiceQA.scene("mac");
      });
      await pause(30);
      if (closing) {
        await page.evaluate(() => window.__voiceQA.background("mac"));
        await pause(70);
      }
      await page.evaluate((value) => window.__voiceQA.motion(value), reduced ? "reduce" : "system");
      await pause(30);
      const clip = { x: (page.viewportSize().width - 420) / 2, y: 0, width: 420, height: 180 };
      const records = [];
      await page.screenshot({
        path: resolve(output, name + "-before.png"),
        clip,
        animations: "allow",
      });
      const begin = Date.now();
      if (closing) await page.keyboard.press("Escape");
      else await page.evaluate(() => window.__voiceQA.background("mac"));
      for (let i = 0; i < 8; i++) {
        const deadline = [0, 40, 90, 150, 240, 360, 520, 660][i];
        const remaining = deadline - (Date.now() - begin);
        if (remaining > 0) await pause(remaining);
        const file = name + "-" + i + ".png";
        await page.screenshot({ path: resolve(output, file), clip, animations: "allow" });
        records.push({
          file,
          elapsedMs: Date.now() - begin,
          shape: await page.locator(".voice-panel").evaluateAll((elements) =>
            elements.map((el) => ({
              clip: getComputedStyle(el).clipPath,
              background: getComputedStyle(el).backgroundColor,
              exiting: el.dataset.exiting,
            })),
          ),
        });
      }
      motionSequences[name] = records;
    };
    await captureMotion("enter-normal", false, false);
    await captureMotion("exit-normal", false, true);
    await captureMotion("enter-reduced", true, false);
    await captureMotion("exit-reduced", true, true);
    await page.evaluate(() => window.__voiceQA.motion("system"));
    await page.evaluate(() => window.__voiceQA.background("mac"));
    await pause(120);
    await page.keyboard.press("Escape");
    await pause(70);
    await page.evaluate(() => window.__voiceQA.background("mac"));
    await pause(620);
    assert.equal(await page.locator(".voice-panel").count(), 1);
    assert.equal(
      await page.locator(".voice-panel").evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(0, 0, 0)",
    );
    checks.push("interrupted close/reopen leaves one fully visible black surface");
    await writeFile(
      resolve(output, "popup-motion-verification.json"),
      JSON.stringify(
        {
          motionSequences,
          entryMs: 520,
          exitMs: 220,
          notchIllustration: true,
          limitations: ["sampled screenshots are not an FPS or GPU benchmark"],
        },
        null,
        2,
      ),
    );
    await page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      useHub.getState().newSession("single", "", { kind: "lumo", activate: false });
      await window.__voiceQA.background("mac", true);
    });
    const automatic = page.getByRole("region", { name: "Lumo 管家语音输入" });
    const before = await page.evaluate(() => window.__voiceQA.requests.length);
    await page.waitForFunction(() => window.__voiceQA.state().phase === "listening");
    await page.evaluate(() => window.__voiceQA.text("先运行测试。"));
    await pause(700);
    assert.equal(await page.evaluate(() => window.__voiceQA.requests.length), before);
    const lastTranscriptAt = await page.evaluate(() => {
      window.__voiceQA.text("先运行测试。再整理结果。");
      return performance.now();
    });
    assert.equal(await automatic.getByRole("textbox").inputValue(), "先运行测试。再整理结果。");
    await page.screenshot({ path: resolve(output, "21-shortcut-listening.png") });
    const receipt = await automatic.getByRole("region", { name: "Lumo 管家回执" });
    await receipt.getByRole("button", { name: "打开 Lumo 管家" }).waitFor();
    await automatic.getByRole("textbox").waitFor({ state: "hidden" });
    const delivery = await page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      const hub = useHub.getState();
      return {
        request: window.__voiceQA.requests.at(-1),
        count: window.__voiceQA.requests.length,
        concierge: hub.sessions.find((session) => session.kind === "lumo")?.id,
        active: hub.activeSession,
      };
    });
    assert.equal(delivery.count, before + 1);
    assert.equal(delivery.request.text, "先运行测试。再整理结果。");
    assert.equal(delivery.request.sessionId, delivery.concierge);
    assert.equal(delivery.active, "voice-qa-chat");
    metrics.shortcutLastTranscriptToAcceptanceMs = Math.round(
      delivery.request.acceptedAt - lastTranscriptAt,
    );
    metrics.shortcutTimingSource =
      "browser wall clock, synthetic ASR final after 220ms; no model call";
    await page.screenshot({ path: resolve(output, "22-shortcut-receipt.png") });
    checks.push(
      "shortcut submits both sentences once after silence to the background Lumo session",
    );

    await page.goto("http://127.0.0.1:" + port + "/?voice-settings-qa=1#voice-settings-qa");
    const language = page.getByRole("combobox", { name: "语音识别语言", exact: true });
    await language.click();
    await page.getByRole("option", { name: "English (US)", exact: true }).click();
    assert((await language.textContent()).includes("English"));
    await language.click();
    await pause(220);
    await page.screenshot({ path: resolve(output, "20-voice-settings-select.png") });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "打开系统语音设置", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "打开系统语音设置", exact: true }).count(),
      1,
    );
    checks.push(
      "voice settings use the shared keyboard-accessible Select and a compact secondary settings button",
    );
    assert.deepEqual(errors, []);
    await writeFile(
      resolve(output, "ui-verification.json"),
      JSON.stringify(
        {
          checks,
          errors,
          metrics,
          motionFrames: {
            normal: frames,
            reduced: ["neon-reduced-0.png", "neon-reduced-1.png", "neon-reduced-2.png"],
          },
          submissions: await page.evaluate(() => window.__voiceQA.requests),
          syntheticSpeech: true,
          notchGeometryIllustrated: true,
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ checks, errors, output }, null, 2));
  } finally {
    const video = page.video();
    await context.close();
    if (video) await rename(await video.path(), resolve(output, "notch-motion-voice-demo.webm"));
    await browser.close();
    await server.close();
  }
}
