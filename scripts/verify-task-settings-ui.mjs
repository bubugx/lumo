import { createServer } from "vite";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const output = resolve(
  process.env.LUMO_TASK_SETTINGS_QA_OUTPUT ||
    ".lumo/sessions/af9b3c4a-e0a6-4e43-af86-de71e03e2c4e/artifacts/e17a8a31-28ce-453e-8e0b-8c7466f985bb",
);
await mkdir(output, { recursive: true });
const source = `
import React from 'react';import {createRoot} from 'react-dom/client';
import {TaskInboxPage} from './components/TaskInbox';import {useHub} from './lib/store';
import {useTaskInbox,useTaskAutomation} from './lib/task-inbox';
import './styles.less';import './theme.less';import '@lumo/ui/style.less';
const page={items:[],total:0,counts:{pending:0,started:0,dismissed:0}};
let settings={revision:1,enabled:false,concurrency:3,maxWaiting:6,rules:'每轮执行前检查验收要求。',notificationChannelIds:['missing'],columns:[{id:'existing',name:'待业务确认',stage:'ready',automatic:false}],retentionDays:7};
let defaults={revision:1,permissionMode:'ask'};
let channels=[{id:'wechat',name:'工作提醒',kind:'wechat',enabled:true,config:{},configuredSecrets:[]},{id:'feishu',name:'项目群',kind:'feishu',enabled:true,config:{},configuredSecrets:[]},{id:'disabled',name:'暂停提醒',kind:'slack',enabled:false,config:{},configuredSecrets:[]}];
const writes=[];
window.taskSettingsQA={settings:()=>settings,defaults:()=>defaults,writes,channels:()=>channels,invoke:async(command,args={})=>{
 if(command==='task_defaults_settings')return structuredClone(defaults);
 if(command==='task_defaults_save'){if(args.settings.revision!==defaults.revision)throw Error('任务默认设置已更新，请重新载入后保存');defaults=structuredClone({...args.settings,revision:defaults.revision+1});return defaults;}
 if(command==='task_automation_settings')return structuredClone(settings);
 if(command==='task_automation_save'){if(args.settings.revision!==settings.revision)throw Error('调度设置已更新，请重新打开后再保存。');settings=structuredClone({...args.settings,revision:settings.revision+1});writes.push(structuredClone(settings));return settings;}
 if(command==='task_inbox_list')return page;
 if(command==='notification_channels')return channels;
 if(command==='notification_channel_delete'){channels=channels.filter(c=>c.id!==args.id);return;}
 if(command==='notification_channel_save'){channels=[...channels.filter(c=>c.id!==args.channel.id),args.channel];return args.channel;}
 throw Error('Unexpected fixture command '+command);
},conflict:()=>{settings={...settings,revision:settings.revision+1,rules:'另一窗口更新的规则'};useTaskAutomation.setState({settings})}};
useHub.setState({ready:true,page:'inbox',sessions:[],workspaces:[],resources:[],plugins:[],detections:[{id:'codex',installed:true}],save:async()=>{}});
useTaskInbox.setState({page,error:''});
createRoot(document.getElementById('root')).render(<div className='app-shell'><TaskInboxPage/></div>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  cacheDir: resolve("work/qa/task-settings-vite-cache"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_TASK_SETTINGS_QA_PORT || 1489),
    strictPort: true,
  },
  plugins: [
    {
      name: "task-settings-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              "  if (window.taskSettingsQA) return window.taskSettingsQA.invoke(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
});
await vite.listen();
console.log("TASK_SETTINGS_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    recordVideo: { dir: output, size: { width: 1440, height: 940 } },
  });
  const page = await context.newPage(),
    errors = [],
    checks = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const menu = async (label) => {
    await page.getByRole("button", { name: "更多任务操作", exact: true }).click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const capture = (name) =>
    page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
  try {
    await page.goto(vite.resolvedUrls.local[0]);
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("button", { name: "开启自动调度", exact: true })
      .waitFor({ state: "visible" });
    await page.getByRole("button", { name: "更多任务操作", exact: true }).click();
    await capture("01-task-more-menu");
    await page.getByRole("menuitem", { name: "自动调度设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "自动调度设置", exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByText("自定义任务队列", { exact: true }).count(), 0);
    const picker = dialog.getByRole("group", { name: "需要我处理时通知", exact: true });
    await picker.getByText("微信 · ClawBot", { exact: true }).waitFor();
    await picker.getByLabel(/工作提醒/).check();
    await picker.getByLabel(/项目群/).check();
    assert(await picker.getByLabel(/暂停提醒/).isDisabled());
    await picker.getByLabel(/渠道已删除或不可用/).click();
    assert.equal(await picker.getByLabel(/渠道已删除或不可用/).count(), 0);
    await picker.getByRole("button", { name: "管理通知渠道", exact: true }).click();
    const manager = page.getByRole("dialog", { name: "管理通知渠道", exact: true });
    await manager.waitFor();
    await manager.getByText("工作提醒", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await manager.waitFor({ state: "hidden" });
    await picker.scrollIntoViewIfNeeded();
    await capture("02-task-notification-channels");
    await dialog.getByRole("button", { name: "保存调度设置", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(
      await page.evaluate(() => window.taskSettingsQA.settings().notificationChannelIds),
      ["wechat", "feishu"],
    );
    checks.push(
      "same notification picker as schedules: provider names, multiple channels, disabled/deleted channels, management dialog, persisted channel IDs",
    );
    await menu("自动调度设置");
    await page.getByRole("button", { name: "恢复系统通知", exact: true }).click();
    await page.getByRole("button", { name: "保存调度设置", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(
      await page.evaluate(() => window.taskSettingsQA.settings().notificationChannelIds),
      [],
    );
    checks.push("clearing channels restores default system notification");
    await menu("创建任务队列");
    const queue = page.getByRole("dialog", { name: "创建任务队列", exact: true });
    await queue.getByRole("textbox", { name: "队列名称 1", exact: true }).waitFor();
    assert.equal(await queue.getByRole("textbox").count(), 1);
    await queue.getByRole("textbox", { name: "队列名称 1", exact: true }).fill("待设计确认");
    assert.equal(await queue.getByRole("combobox").count(), 0);
    assert.equal(
      await queue
        .getByRole("switch", { name: "队列 1需要确认", exact: true })
        .getAttribute("aria-checked"),
      "true",
    );
    await capture("03-create-task-queue");
    await queue.getByRole("button", { name: "保存任务队列", exact: true }).click();
    await queue.waitFor({ state: "hidden" });
    const saved = await page.evaluate(() => window.taskSettingsQA.settings());
    assert.equal(saved.columns.length, 2);
    assert.equal(saved.columns[1].name, "待设计确认");
    assert.equal(saved.columns[1].stage, undefined);
    assert.equal(saved.columns[1].automatic, false);
    assert.equal(saved.concurrency, 3);
    assert.equal(saved.rules, "每轮执行前检查验收要求。");
    await menu("管理任务队列");
    const management = page.getByRole("dialog", { name: "管理任务队列", exact: true });
    await management.getByRole("textbox", { name: "队列名称 2", exact: true }).fill("取消的改名");
    await management.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(
      (await page.evaluate(() => window.taskSettingsQA.settings())).columns[1].name,
      "待设计确认",
    );
    await menu("管理任务队列");
    await management.getByRole("button", { name: "删除队列 1", exact: true }).click();
    await management.getByRole("button", { name: "保存任务队列", exact: true }).click();
    await management.waitFor({ state: "hidden" });
    assert.equal((await page.evaluate(() => window.taskSettingsQA.settings())).columns.length, 1);
    checks.push(
      "queue creation shows only the new business group; create, cancellation, delete and confirmation policy persist without legacy stages or changes to scheduling fields",
    );
    await menu("管理任务队列");
    await management.waitFor();
    await page.evaluate(() => window.taskSettingsQA.conflict());
    await management.getByRole("button", { name: "保存任务队列", exact: true }).click();
    await management.getByRole("alert").filter({ hasText: "调度设置已更新" }).waitFor();
    assert.equal(
      (await page.evaluate(() => window.taskSettingsQA.settings())).rules,
      "另一窗口更新的规则",
    );
    await management.getByRole("button", { name: "取消", exact: true }).click();
    checks.push(
      "concurrent settings updates reject a stale queue save and preserve the newer settings",
    );
    await menu("全局设置");
    const global = page.getByRole("dialog", { name: "全局设置", exact: true });
    await global.waitFor();
    await global.getByText(/新建任务默认继承这里的执行器、模型、思考深度和操作权限/).waitFor();
    assert.equal(await global.getByText("自定义任务队列", { exact: true }).count(), 0);
    await global.getByRole("combobox", { name: "默认操作权限", exact: true }).click();
    await page.getByRole("option", { name: "完全访问", exact: true }).click();
    await global.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(
      (await page.evaluate(() => window.taskSettingsQA.defaults())).permissionMode,
      "ask",
    );
    checks.push(
      "global task settings are separate from scheduling, describe task inheritance and preserve defaults on cancellation",
    );
    await menu("全局设置");
    await global.getByRole("combobox", { name: "默认操作权限", exact: true }).click();
    await page.getByRole("option", { name: "完全访问", exact: true }).click();
    await global.getByRole("button", { name: "保存全局设置", exact: true }).click();
    await global.waitFor({ state: "hidden" });
    assert.equal(
      (await page.evaluate(() => window.taskSettingsQA.defaults())).permissionMode,
      "full",
    );
    assert.equal((await page.evaluate(() => window.taskSettingsQA.settings())).concurrency, 3);
    checks.push(
      "saving global permissions persists the independent defaults record without changing scheduler concurrency",
    );
    for (const width of [1050, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const header = page.locator(".inbox-workbench-header");
      const overflow = await header.evaluate((el) => el.scrollWidth > el.clientWidth);
      assert(!overflow);
    }
    checks.push("task toolbar fits at 1050 and 1440 px");
    assert.deepEqual(errors, []);
  } catch (error) {
    await capture("task-settings-failure");
    throw error;
  } finally {
    const report = {
      passed: checks.length === 7 && errors.length === 0,
      checks,
      errors,
      syntheticTransport: true,
    };
    await writeFile(
      join(output, "task-settings-verification.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
    await context.close();
    await page.video()?.saveAs(join(output, "task-settings-demo.webm"));
    await browser.close();
    await vite.close();
  }
}
