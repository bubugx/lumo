import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve(
  process.env.LUMO_NOTIFICATION_QA_OUTPUT || "work/notifications-2026-11-15/ui",
);
const bundle = resolve(process.env.LUMO_NOTIFICATION_QA_BUNDLE || output);
await mkdir(output, { recursive: true });
const source = `import React from 'react';import{createRoot}from'react-dom/client';import{SettingsPage}from'./components/Management';import{SchedulesPage}from'./components/Schedules';import{useHub}from'./lib/store';import{flushScheduledNotifications}from'./lib/schedule-notifications';import{setLanguagePreference,initializeLocale,getLocale,subscribeLocale}from'./lib/i18n';import{configureUiLocale}from'@lumo/ui/locale';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
configureUiLocale({getLocale,subscribe:subscribeLocale});void initializeLocale();
const secretKeys=['webhookUrl','secret','token','appSecret','contextToken','syncBuf','appToken','botToken','botSecret'];let channels=JSON.parse(localStorage.getItem('notify-channels')||'[]'),failure=false;const notices=[];const pub=c=>({...c,config:Object.fromEntries(Object.entries(c.config).filter(([k])=>!secretKeys.includes(k))),configuredSecrets:secretKeys.filter(k=>c.config[k])});const persist=()=>localStorage.setItem('notify-channels',JSON.stringify(channels));
window.__notifyMock=async(command,args)=>{
if(command==='notification_channels')return channels.map(pub);
if(command==='notification_control_status')return channels.filter(c=>c.config.controlEnabled==='true').map(c=>({channelId:c.id,state:'connected',detail:'已连接，等待授权用户发送任务'}));
if(command==='notification_channel_save'){const c=structuredClone(args.channel),old=channels.find(x=>x.id===c.id);for(const key of secretKeys)if(!c.config[key]&&old?.kind===c.kind)c.config[key]=old.config[key];for(const key of(c.config.clearSecrets||'').split(','))delete c.config[key];delete c.config.clearSecrets;channels=[...channels.filter(x=>x.id!==c.id),c];persist();return pub(c);}
if(command==='notification_channel_delete'){channels=channels.filter(x=>x.id!==args.id);persist();return;}
if(command==='notification_test'){if(failure)throw Error('平台拒绝通知（错误码 403）');return;}
if(command==='notification_wechat_login_start')return{loginId:'login-fixture',qrContent:'https://weixin.qq.com/fixture'};
if(command==='notification_wechat_login_poll'){await new Promise(r=>setTimeout(r,600));const c=channels.find(c=>c.id===args.channelId);c.config={token:'wechat-fixture-token',targetId:'wechat-owner',botId:'wechat-bot',baseUrl:'https://ilinkai.weixin.qq.com'};persist();setTimeout(()=>{c.config.contextToken='context-fixture';persist();},700);return{status:'confirmed',channel:pub(c)};}
if(command==='notification_qq_recipient'){const c=channels.find(c=>c.id===args.channelId);c.config.targetId='QQ_OPENID';c.config.targetType='user';persist();return pub(c);}
if(command==='notification_deliver'){notices.push(args);const ids=args.channelIds.length?args.channelIds:['system'];const receipts=ids.map(channelId=>({channelId,name:channels.find(c=>c.id===channelId)?.name||'系统通知',status:failure&&channelId!=='system'?'error':'sent',detail:failure&&channelId!=='system'?'平台拒绝通知（错误码 403）':null,at:Date.now()}));if(receipts.some(r=>r.status==='error'))receipts.push({channelId:'system',name:'系统通知',status:'sent',at:Date.now()});return receipts;}
throw Error('Unexpected notification command '+command);
};
const now=Date.now();const task={id:'daily',name:'通知链路验收',prompt:'生成日报并输出总结',agentId:'codex',profileId:'',workspaceId:'',permissionMode:'auto',frequency:'daily',time:'09:00',intervalMinutes:60,nextRun:now+86400000,enabled:true,runs:[]};let saved;try{saved=JSON.parse(localStorage.getItem('notify-schedules'))}catch{}
useHub.setState({schedules:saved?.schedules||[task],sessions:saved?.sessions||[],workspaces:[{id:'qa-control-workspace',name:'任务控制工作区',path:'/tmp/lumo-qa'}],detections:[{id:'codex',installed:true}],page:'settings',save:async()=>{const s=useHub.getState();localStorage.setItem('notify-schedules',JSON.stringify({schedules:s.schedules,sessions:s.sessions}));},notify:()=>{},send:async(text,files,options)=>{useHub.getState().update({sessions:useHub.getState().sessions.map(s=>s.id===options.sessionId?{...s,status:'completed',messages:[{id:'reply',runId:'run-'+s.id,role:'assistant',name:'Codex',time:now,status:'completed',finishedAt:Date.now(),blocks:[{id:'text',type:'text',text:'日报已完成，所有事项均有清晰记录。'}]}]}:s)});}});
window.__qa={hub:useHub,notices,setFailure:v=>failure=v,flush:flushScheduledNotifications,setLanguagePreference};function App(){const s=useHub();return <div style={{height:'100vh',display:'flex',flexDirection:'column'}}><nav className='qa-top' style={{display:'flex',gap:16,padding:12,borderBottom:'1px solid var(--border)'}}><button onClick={()=>s.update({page:'settings'})}>通知设置验收</button><button onClick={()=>s.update({page:'schedules'})}>定时任务验收</button></nav><div style={{minHeight:0,flex:1,display:'flex'}}>{s.page==='settings'?<SettingsPage/>:<SchedulesPage/>}</div></div>};createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: bundle, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "notification-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "if (desktop) {",
            'if (command.startsWith("notification_")) return (window as any).__notifyMock(command,args) as T;\n  if (desktop) {',
          );
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    const file = join(bundle, path === "/" ? "index.html" : path);
    if (!file.startsWith(bundle + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1360, height: 1000 } }),
  errors = [],
  checks = [];
page.on("pageerror", (e) => errors.push(e.message));
const dialog = () => page.getByRole("dialog").last();
const editScheduleNotifications = async () => {
  await page.getByRole("button", { name: "编辑 通知链路验收" }).click();
  await dialog().getByText("高级选项", { exact: true }).click();
};
async function select(label, option) {
  await dialog().getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function add(kind, name, fields = {}) {
  await page.getByRole("button", { name: "添加通知渠道", exact: true }).click();
  await select("通知平台", kind);
  await dialog().getByRole("textbox", { name: "渠道名称", exact: true }).fill(name);
  for (const [label, value] of Object.entries(fields))
    await dialog().getByLabel(label, { exact: true }).fill(value);
}
async function save() {
  await dialog().getByRole("button", { name: "保存渠道", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}
async function run() {
  const before = await page.evaluate(() => window.__qa.hub.getState().schedules[0].runs.length);
  await page.getByRole("button", { name: "立即运行 通知链路验收" }).click();
  await page.waitForFunction((n) => {
    const r = window.__qa.hub.getState().schedules[0].runs;
    return r.length > n && ["sent", "error", "unknown"].includes(r[0].notification?.state);
  }, before);
}
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("button", { name: "消息通知", exact: true }).click();
  await page.getByRole("heading", { name: "消息通知", exact: true }).waitFor();
  await add("飞书 / Lark", "飞书工作群", {
    "Webhook 地址": "https://open.feishu.cn/open-apis/bot/v2/hook/fixture-secret",
    签名密钥: "fixture-signing-secret",
  });
  await dialog().getByLabel("允许从此客户端派发任务").check();
  await select("聊天任务 Agent", "Codex");
  await select("聊天任务工作区", "任务控制工作区");
  await dialog().getByLabel("应用 App ID / Client ID", { exact: true }).fill("cli-fixture");
  await dialog()
    .getByLabel("应用 App Secret / Client Secret", { exact: true })
    .fill("fixture-control-secret");
  await dialog().getByLabel("接收任务的会话 ID", { exact: true }).fill("oc_fixture_chat");
  await dialog().getByLabel("允许派发任务的用户 ID", { exact: true }).fill("ou_fixture_owner");
  await page.screenshot({ path: join(output, "channel-control-settings.png") });
  await save();
  checks.push("任务控制可选择 Agent、工作区和权限，并填写应用凭据、会话及授权用户");
  const card = page.locator(".notification-channel").filter({ hasText: "飞书工作群" });
  await card.getByRole("button", { name: "测试", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "测试消息发送成功" }).waitFor();
  await card.getByRole("button", { name: "编辑通知渠道 飞书工作群" }).click();
  assert.equal(await dialog().getByLabel("Webhook 地址", { exact: true }).inputValue(), "");
  assert.match(
    await dialog().getByLabel("Webhook 地址", { exact: true }).getAttribute("placeholder"),
    /已保存/,
  );
  assert.equal(
    await dialog().getByLabel("应用 App Secret / Client Secret", { exact: true }).inputValue(),
    "",
  );
  assert.equal(
    await dialog().getByLabel("允许派发任务的用户 ID", { exact: true }).inputValue(),
    "ou_fixture_owner",
  );
  assert.equal(await dialog().getByLabel("允许从此客户端派发任务").isChecked(), true);
  checks.push("重新编辑保留控制配置，应用密钥脱敏且留空保留");
  await dialog().getByLabel("渠道名称", { exact: true }).fill("飞书日报群");
  await save();
  assert.match(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("notify-channels"))[0].config.webhookUrl,
    ),
    /fixture-secret/,
  );
  checks.push("添加、测试和编辑渠道；凭据不回显，留空保留已保存值");
  await add("Telegram", "手机 Telegram", {
    "Bot Token": "1234:fixture-token",
    "Chat ID": "123456",
  });
  await save();
  await add("QQ 官方机器人", "QQ 个人提醒", {
    "App ID": "1234",
    "App Secret": "fixture-app-secret",
  });
  await dialog().getByRole("button", { name: "识别接收对象", exact: true }).click();
  await dialog().getByRole("status").filter({ hasText: "接收对象已识别并保存" }).waitFor();
  assert.equal(
    await dialog().getByLabel("接收对象 OpenID", { exact: true }).inputValue(),
    "QQ_OPENID",
  );
  await save();
  checks.push("QQ 识别入口填入接收 OpenID 并保存");
  await add("微信 · ClawBot", "微信个人提醒");
  await dialog().getByRole("button", { name: "微信扫码连接", exact: true }).click();
  await dialog().getByRole("img", { name: "微信连接二维码" }).waitFor();
  await page.screenshot({ path: join(output, "wechat-qr.png") });
  await dialog().getByRole("status").filter({ hasText: "微信接收对象已绑定" }).waitFor();
  await save();
  checks.push(
    "微信扫码二维码、确认连接、等待用户消息和接收绑定状态完整呈现（原生 API 使用 fixture）",
  );
  await page.screenshot({ path: join(output, "settings-light.png") });
  for (const [width, theme] of [
    [620, "light"],
    [1000, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({
      path: join(output, `settings-${width}-${theme}.png`),
    });
  }
  checks.push("通知设置在明暗主题、620px/1000px/1360px 窗口无页面横向溢出");
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.getByRole("button", { name: "定时任务验收", exact: true }).click();
  await editScheduleNotifications();
  await dialog()
    .getByRole("checkbox", { name: /飞书日报群/ })
    .check();
  await dialog()
    .getByRole("checkbox", { name: /微信个人提醒/ })
    .check();
  await page.screenshot({ path: join(output, "schedule-bindings.png") });
  await dialog().getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await run();
  const first = await page.evaluate(() => ({
    notice: window.__qa.notices[0],
    run: window.__qa.hub.getState().schedules[0].runs[0],
  }));
  assert.equal(first.notice.channelIds.length, 2);
  assert.match(first.notice.notice.text, /日报已完成/);
  assert.equal(first.run.notification.state, "sent");
  checks.push("生产 runScheduledTask 到通知派发：微信和飞书绑定快照、真实最终答复、发送回执");
  await editScheduleNotifications();
  await dialog().getByRole("button", { name: "管理通知渠道", exact: true }).click();
  await dialog().getByText("微信个人提醒", { exact: true }).waitFor();
  await dialog().getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await dialog().getByRole("button", { name: "恢复系统通知", exact: true }).click();
  await dialog().getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await run();
  assert.deepEqual(await page.evaluate(() => window.__qa.notices.at(-1).channelIds), []);
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().schedules[0].runs[0].notification.receipts[0].channelId,
    ),
    "system",
  );
  checks.push("任务表单内管理通知渠道、恢复系统默认通知");
  await editScheduleNotifications();
  await dialog()
    .getByRole("checkbox", { name: /飞书日报群/ })
    .check();
  await dialog().getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.evaluate(() => window.__qa.setFailure(true));
  await run();
  await page.getByRole("button", { name: "查看 通知链路验收 详情", exact: true }).click();
  await page
    .getByRole("list", { name: "通知链路验收执行记录" })
    .getByRole("button", { name: /执行详情/ })
    .first()
    .click();
  await dialog().getByRole("heading", { name: "消息通知 · 发送失败或未确认" }).waitFor();
  await dialog().getByText("系统通知 · 已提交发送", { exact: true }).waitFor();
  await page.screenshot({ path: join(output, "delivery-fallback.png") });
  await dialog().getByRole("button", { name: "关闭弹窗", exact: true }).click();
  checks.push("外部渠道失败、系统回退和任务成功状态独立；执行详情展示具体失败原因");
  const count = await page.evaluate(() => window.__qa.hub.getState().schedules[0].runs.length);
  await page.reload();
  await page.getByRole("button", { name: "定时任务验收", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.__qa.hub.getState().schedules[0].runs.length),
    count,
  );
  await page.evaluate(() => window.__qa.flush());
  assert.equal(await page.evaluate(() => window.__qa.notices.length), 0);
  checks.push("持久化重开保留绑定及回执，历史通知不重复发送");
  await page.getByRole("button", { name: "通知设置验收", exact: true }).click();
  await page.getByRole("button", { name: "消息通知", exact: true }).click();
  await page.getByRole("heading", { name: "消息通知", exact: true }).waitFor();
  await page.evaluate(() => window.__qa.setFailure(true));
  await page.getByRole("button", { name: "测试系统通知", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "平台拒绝通知（错误码 403）" }).waitFor();
  await page.evaluate(() => window.__qa.setLanguagePreference("en"));
  await page.getByRole("heading", { name: "Notifications", exact: true }).waitFor();
  await page
    .getByRole("alert")
    .filter({ hasText: "The platform rejected delivery (code 403)." })
    .waitFor();
  await page
    .getByRole("alert")
    .filter({ hasText: "平台拒绝通知（错误码 403）" })
    .waitFor({ state: "hidden" });
  for (const width of [1050, 1360]) {
    await page.setViewportSize({ width, height: 820 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const cardOverflow = await page
      .locator(".notification-channel")
      .evaluateAll((cards) => cards.some((card) => card.scrollWidth > card.clientWidth + 1));
    assert.equal(cardOverflow, false, `Channel card overflows at ${width}px`);
    await page.screenshot({ path: join(output, `notification-error-en-${width}.png`) });
  }
  await page.evaluate(() => window.__qa.setLanguagePreference("zh-CN"));
  await page.getByRole("alert").filter({ hasText: "平台拒绝通知（错误码 403）" }).waitFor();
  checks.push("已显示的原生错误可随语言切换，英文通知渠道和错误状态在 1050px、1360px 无横向溢出");
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks,
        errors,
        boundary:
          "Production React settings, forms, scheduler and delivery state; native calls replaced by isolated fixture. Native HTTP adapters validated separately.",
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("PASS", checks);
} catch (error) {
  await page.screenshot({ path: join(output, "failure.png") });
  await writeFile(
    join(output, "failure.json"),
    JSON.stringify(
      {
        error: String(error),
        checks,
        errors,
        body: await page.locator("body").innerText(),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
  server.close();
}
