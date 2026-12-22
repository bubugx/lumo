import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "vite";
import { chromium } from "playwright";

const output = resolve(
  process.env.LUMO_SCHEDULE_EXCLUSIONS_QA_OUTPUT ||
    ".lumo/sessions/b684454e-56a1-49af-ae93-f53178ace5bf/artifacts/fb9c8b08-a03c-46ad-ae4c-16356b92f674",
);
await mkdir(output, { recursive: true });
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{SchedulesPage}from'./components/Schedules';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const task={id:'qa-exclusions',name:'项目例行检查',prompt:'检查项目状态并整理本轮发现。',agentId:'codex',profileId:'',workspaceId:'qa-project',permissionMode:'ask',frequency:'interval',time:'09:00',intervalMinutes:15,nextRun:Date.now()+420000,enabled:true,runs:[]};
const saved=JSON.parse(localStorage.getItem('lumo-exclusions-qa')||'null');
window.scheduleExclusionsQA={hub:useHub,saves:0,hold:false,invoke:async(command)=>{if(command==='notification_channels')return[];throw Error('Unexpected QA command: '+command)}};
useHub.setState({ready:true,page:'schedules',sessions:[],schedules:saved||[task],resources:[],plugins:[],profiles:[],workspaces:[{id:'qa-project',name:'Lumo 演示项目',path:'/fixture/lumo'}],detections:[{id:'codex',installed:true}],
save:async()=>{window.scheduleExclusionsQA.saves++;if(window.scheduleExclusionsQA.hold)await new Promise(done=>window.scheduleExclusionsQA.release=done);localStorage.setItem('lumo-exclusions-qa',JSON.stringify(useHub.getState().schedules))},notify:()=>{},send:async()=>{throw Error('QA does not launch agents')}});
document.documentElement.dataset.theme='light';
createRoot(document.getElementById('root')).render(<div className='app-shell' style={{display:'flex',height:'100vh'}}><SchedulesPage/></div>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_SCHEDULE_EXCLUSIONS_QA_PORT || 1495),
    strictPort: true,
  },
  plugins: [
    {
      name: "schedule-exclusions-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              "  if (window.scheduleExclusionsQA) return window.scheduleExclusionsQA.invoke(command, args);\n  if (desktop) {",
            );
      },
    },
  ],
});
await vite.listen();
const url = vite.resolvedUrls.local[0];
console.log("SCHEDULE_EXCLUSIONS_QA_URL " + url);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const videoDirectory = await mkdtemp(
    join(process.env.LUMO_QA_TEMP_DIR || tmpdir(), "schedule-exclusions-"),
  );
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    recordVideo: { dir: videoDirectory, size: { width: 1440, height: 1000 } },
  });
  const page = await context.newPage();
  const errors = [],
    checks = [],
    screenshots = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dialog = page.getByRole("dialog", { name: "编辑定时任务", exact: true });
  const rules = page.getByRole("dialog", { name: "禁用时间", exact: true });
  const configure = dialog.getByRole("button", { name: "配置禁用时间", exact: true });
  const capture = async (name) => {
    await page.screenshot({ path: join(output, name + ".png"), animations: "disabled" });
    screenshots.push(name + ".png");
  };
  const tab = (name) => rules.getByRole("tab", { name: new RegExp(`^${name}(，|$)`) });
  const add = rules.locator("[data-add-exclusion]");
  const group = (number) => rules.getByRole("group", { name: `禁用规则 ${number}`, exact: true });
  const edit = (number) =>
    rules.getByRole("button", { name: `编辑禁用规则 ${number}`, exact: true });
  const selectDateKind = async (number, name) => {
    await page.getByRole("combobox", { name: `禁用规则 ${number}日期类型`, exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const noOverflow = async (name, subject = rules) => {
    const sizes = await subject.evaluate((element) => ({
      width: element.clientWidth,
      scroll: element.scrollWidth,
      body: element.querySelector(".modal-body").clientWidth,
      bodyScroll: element.querySelector(".modal-body").scrollWidth,
      tabs: [...element.querySelectorAll('[role="tab"]')].map((tab) => ({
        width: tab.clientWidth,
        scroll: tab.scrollWidth,
      })),
    }));
    assert(
      sizes.scroll <= sizes.width + 1 &&
        sizes.bodyScroll <= sizes.body + 1 &&
        sizes.tabs.every((tab) => tab.scroll <= tab.width + 1),
      `${name} overflow: ${JSON.stringify(sizes)}`,
    );
  };
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "编辑 项目例行检查", exact: true }).click();
    await dialog.waitFor();
    assert.equal(await dialog.locator(".schedule-advanced").getAttribute("open"), null);
    assert.equal(await configure.isVisible(), false);
    await capture("01-default-collapsed");
    const advanced = dialog.locator(".schedule-advanced > summary");
    await advanced.focus();
    await page.keyboard.press("Enter");
    assert.equal(await dialog.getByRole("tablist").count(), 0);
    assert.equal(await dialog.locator(".schedule-exclusions").count(), 0);
    await configure.scrollIntoViewIfNeeded();
    await capture("02-compact-task-empty");
    await configure.click();
    assert.equal(
      await rules.getByRole("tablist", { name: "禁用规则类型" }).getByRole("tab").count(),
      3,
    );
    for (const name of ["每天时段", "每周时段", "指定日期"])
      await rules.getByRole("tab", { name, exact: true }).waitFor();
    assert.equal(await rules.locator(".schedule-exclusion-count").count(), 0);
    assert.equal(await rules.getByRole("button", { name: /完成配置|保存|确认/ }).count(), 0);
    const layers = await rules.evaluate((element) => ({
      child: Number(getComputedStyle(element).zIndex),
      shade: Number(getComputedStyle(document.querySelector(".schedule-exclusions-shade")).zIndex),
      parent: Number(
        getComputedStyle(document.querySelector(".modal:not(.schedule-exclusions-modal)")).zIndex,
      ),
    }));
    assert(layers.child > layers.shade && layers.shade > layers.parent, JSON.stringify(layers));
    await add.click();
    assert.equal(await tab("每天时段").locator(".schedule-exclusion-count").innerText(), "1 条");
    assert.equal(await rules.locator(".schedule-exclusion-count").count(), 1);
    const first = group(1);
    assert.equal(
      await first.getByRole("button", { name: "禁用规则 1开始时间", exact: true }).innerText(),
      "22:00",
    );
    assert.match(await first.innerText(), /跨午夜/);
    await first.getByRole("button", { name: "禁用规则 1开始时间", exact: true }).click();
    const time = page.getByRole("dialog", { name: "选择禁用规则 1开始时间", exact: true });
    await time.getByRole("combobox", { name: "禁用规则 1开始时间小时", exact: true }).click();
    await page.getByRole("option", { name: "23", exact: true }).click();
    await time.getByRole("button", { name: "确定", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".time-picker-popover").waitFor({ state: "detached" });
    await rules.waitFor();
    await first.scrollIntoViewIfNeeded();
    await capture("03-daily-overnight-light");
    await tab("每周时段").click();
    assert.equal(await first.count(), 0);
    await add.click();
    const second = group(2);
    assert(await second.getByRole("checkbox", { name: "全天", exact: true }).isChecked());
    assert.equal(
      await second.getByRole("button", { name: "周六", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await second.getByRole("button", { name: "周五", exact: true }).click();
    await second.scrollIntoViewIfNeeded();
    await capture("04-weekly-all-day");
    await tab("指定日期").click();
    await add.click();
    assert.equal(await rules.locator(".schedule-exclusion-row").count(), 1);
    assert.equal(await rules.locator(".schedule-exclusion-compact").count(), 0);
    const third = group(3);
    await third.getByRole("button", { name: "禁用规则 3结束时间", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "选择禁用规则 3结束时间", exact: true });
    await picker.getByRole("gridcell", { selected: true }).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await picker.getByRole("button", { name: "确定", exact: true }).click();
    const rangeEnd = await third
      .getByRole("button", { name: "禁用规则 3结束时间", exact: true })
      .innerText();
    await add.click();
    assert.equal(await rules.locator(".schedule-exclusion-row").count(), 1);
    assert.equal(await rules.locator(".schedule-exclusion-compact").count(), 1);
    await selectDateKind(4, "指定时间点");
    await page.getByRole("button", { name: "禁用规则 4时间点", exact: true }).click();
    const point = page.getByRole("dialog", { name: "选择禁用规则 4时间点", exact: true });
    await point.getByRole("combobox", { name: "禁用规则 4时间点分钟", exact: true }).click();
    await page.getByRole("option", { name: "01", exact: true }).click();
    await point.getByRole("button", { name: "确定", exact: true }).click();
    const pointText = await group(4)
      .getByRole("button", { name: "禁用规则 4时间点", exact: true })
      .innerText();
    await selectDateKind(4, "日期时间段");
    assert.equal(
      await group(4).getByRole("button", { name: "禁用规则 4开始时间", exact: true }).innerText(),
      pointText,
    );
    await selectDateKind(4, "指定时间点");
    assert.equal(
      await group(4).getByRole("button", { name: "禁用规则 4时间点", exact: true }).innerText(),
      pointText,
    );
    assert.equal(await rules.locator(".schedule-exclusion-row").count(), 1);
    assert.equal(await rules.locator(".schedule-exclusion-compact").count(), 1);
    await tab("指定日期").focus();
    await page.keyboard.press("Home");
    assert.equal(await tab("每天时段").getAttribute("aria-selected"), "true");
    assert(await tab("每天时段").evaluate((element) => element === document.activeElement));
    await edit(1).click();
    assert.equal(
      await first.getByRole("button", { name: "禁用规则 1开始时间", exact: true }).innerText(),
      "23:00",
    );
    await tab("每天时段").focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await tab("每周时段").getAttribute("aria-selected"), "true");
    await edit(2).click();
    assert.equal(
      await second.getByRole("button", { name: "周五", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await tab("每周时段").focus();
    await page.keyboard.press("End");
    assert.equal(await tab("指定日期").getAttribute("aria-selected"), "true");
    await edit(3).click();
    assert.equal(
      await third.getByRole("button", { name: "禁用规则 3结束时间", exact: true }).innerText(),
      rangeEnd,
    );
    await tab("指定日期").focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await tab("每天时段").getAttribute("aria-selected"), "true");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tab("指定日期").getAttribute("aria-selected"), "true");
    for (const [label, count] of [
      ["每天时段", 1],
      ["每周时段", 1],
      ["指定日期", 2],
    ])
      assert.equal(await tab(label).getAttribute("aria-label"), `${label}，${count} 条规则`);
    for (const [label, count] of [
      ["每天时段", 1],
      ["每周时段", 1],
      ["指定日期", 2],
    ]) {
      const badge = tab(label).locator(".schedule-exclusion-count");
      assert.equal(await badge.innerText(), `${count} 条`);
      assert(
        Number.parseFloat(
          await badge.evaluate((element) => getComputedStyle(element).borderTopWidth),
        ) > 0,
      );
    }
    checks.push(
      "高级选项默认折叠，主任务表单只保留禁用时间摘要和配置入口；规则移入子弹窗，遮罩与弹窗层级正确；数量以有边界的“1 条”徽标与页签标题区分；无完成配置或二次保存按钮",
      "每天、每周、日期段和时间点可组合配置；跨页签保留小时、星期与日期，日期类型切换保留开始时间；方向键、Home、End 与循环切换正常；Escape 优先关闭时间选择器",
    );
    await rules.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await rules.waitFor({ state: "detached" });
    await dialog.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "配置禁用时间",
    );
    await dialog.getByText("已设置 4 条规则", { exact: true }).waitFor();
    assert.equal(await dialog.getByRole("tablist").count(), 0);
    assert.equal(await page.evaluate(() => window.scheduleExclusionsQA.saves), 0);
    assert.equal(
      await page.evaluate(() => window.scheduleExclusionsQA.hub.getState().schedules[0].exclusions),
      undefined,
    );
    await configure.scrollIntoViewIfNeeded();
    await capture("05-compact-task-configured");
    await configure.click();
    assert.equal(await tab("指定日期").getAttribute("aria-label"), "指定日期，2 条规则");
    await page.keyboard.press("Escape");
    await rules.waitFor({ state: "detached" });
    await dialog.waitFor();
    checks.push(
      "子弹窗的关闭按钮与 Escape 均只关闭规则配置并恢复入口焦点；修改即时保留到任务表单，关闭后重新打开仍保留，保存任务前持久数据不变",
    );
    await page.evaluate(() => (window.scheduleExclusionsQA.hold = true));
    await dialog.getByRole("button", { name: "保存任务", exact: true }).click();
    const saving = dialog.getByRole("button", { name: "正在保存…", exact: true });
    assert(await saving.isDisabled());
    assert.equal(await configure.isDisabled(), true);
    await configure.evaluate((button) => button.click());
    assert.equal(await rules.count(), 0);
    await saving.evaluate((button) => button.click());
    assert.equal(await page.evaluate(() => window.scheduleExclusionsQA.saves), 1);
    await page.evaluate(() => {
      window.scheduleExclusionsQA.hold = false;
      window.scheduleExclusionsQA.release();
    });
    await dialog.waitFor({ state: "detached" });
    const saved = await page.evaluate(
      () => window.scheduleExclusionsQA.hub.getState().schedules[0],
    );
    assert.deepEqual(
      saved.exclusions.map((rule) => rule.kind),
      ["daily", "weekly", "range", "once"],
    );
    assert.equal(saved.exclusions[0].start, "23:00");
    assert.deepEqual(saved.exclusions[1].weekdays, [6, 0, 5]);
    assert.match(saved.exclusions[3].at, /:01$/);
    await page.reload();
    await page.getByText("已设置 4 条禁用规则", { exact: true }).waitFor();
    await page.getByRole("button", { name: "项目例行检查", exact: true }).click();
    const detail = page.getByRole("dialog", { name: "项目例行检查", exact: true });
    await detail.locator("summary").filter({ hasText: "禁用时间" }).click();
    assert.match(await detail.innerText(), /23:00/);
    assert.match(await detail.innerText(), /每周 五、六、日 · 全天/);
    assert.match(await detail.innerText(), /跳过这一分钟/);
    await capture("06-plan-detail");
    await detail.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await page.getByRole("button", { name: "编辑 项目例行检查", exact: true }).click();
    assert.match(await advanced.innerText(), /4 条禁用规则/);
    await advanced.click();
    await configure.click();
    assert.equal(await rules.locator(".schedule-exclusion-row").count(), 0);
    assert.equal(await rules.locator(".schedule-exclusion-compact").count(), 1);
    await tab("指定日期").click();
    await edit(3).click();
    await rules.locator(".schedule-exclusions").scrollIntoViewIfNeeded();
    for (const [width, theme, name] of [
      [1440, "light", "07-rules-dialog-light"],
      [1440, "dark", "08-rules-dialog-dark"],
      [1050, "light", "09-rules-dialog-narrow"],
      [420, "light", "10-rules-dialog-small"],
    ]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.classList.toggle("dark", theme === "dark");
      }, theme);
      await third.scrollIntoViewIfNeeded();
      await noOverflow(name);
      await capture(name);
    }
    checks.push(
      "真实保存 pending 防重复提交、保存后重载、卡片规则计数与计划详情一致；浅色、深色、1050 和 420 宽度无横向溢出",
    );
    await edit(4).click();
    assert.equal(await rules.locator(".schedule-exclusion-row").count(), 1);
    assert.equal(await rules.locator(".schedule-exclusion-compact").count(), 1);
    await group(4).scrollIntoViewIfNeeded();
    await noOverflow("once-small");
    await capture("11-point-small");
    await tab("每周时段").click();
    await edit(2).click();
    await second.scrollIntoViewIfNeeded();
    await noOverflow("weekly-small");
    await capture("12-weekly-small");
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (const day of ["周五", "周六", "周日"])
      await second.getByRole("button", { name: day, exact: true }).click();
    await tab("每天时段").click();
    await rules.getByRole("alert").filter({ hasText: "至少选择一个星期" }).waitFor();
    await rules.getByRole("button", { name: "关闭弹窗", exact: true }).click();
    await rules.waitFor({ state: "detached" });
    await dialog.getByRole("alert").filter({ hasText: "至少选择一个星期" }).waitFor();
    await dialog.getByRole("button", { name: "保存任务", exact: true }).click();
    assert.equal(await page.evaluate(() => window.scheduleExclusionsQA.saves), 0);
    await configure.click();
    assert.equal(await tab("每周时段").getAttribute("aria-selected"), "true");
    await tab("指定日期").click();
    await rules.getByRole("button", { name: "查看并编辑", exact: true }).click();
    assert.equal(await tab("每周时段").getAttribute("aria-selected"), "true");
    await second.getByRole("button", { name: "周六", exact: true }).waitFor();
    await second.scrollIntoViewIfNeeded();
    await capture("13-validation");
    await second.getByRole("button", { name: "周六", exact: true }).click();
    await tab("指定日期").click();
    await rules.getByRole("button", { name: "删除禁用规则 4", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-add-exclusion"));
    for (let i = 3; i < 20; i++) await add.click();
    for (const label of ["每天时段", "每周时段", "指定日期"]) {
      await tab(label).click();
      assert(await add.isDisabled(), `global rule limit not applied in ${label}`);
    }
    await page.setViewportSize({ width: 420, height: 1000 });
    await noOverflow("two-digit-rule-count-small");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await rules.getByRole("button", { name: "删除禁用规则 20", exact: true }).click();
    assert.equal(await add.isDisabled(), false);
    await tab("每周时段").click();
    await rules.getByRole("button", { name: "删除禁用规则 2", exact: true }).click();
    await rules.getByRole("tab", { name: "每周时段", exact: true }).waitFor();
    assert.equal(await tab("每周时段").locator(".schedule-exclusion-count").count(), 0);
    assert.equal(await rules.locator(".schedule-exclusion-count").count(), 2);
    checks.push("各页签在无规则时只显示类型名称，添加规则显示数量，删除最后一条规则后隐藏数量");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
    await page.keyboard.press("Escape");
    await rules.waitFor({ state: "detached" });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "配置禁用时间",
    );
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("title") === "编辑 项目例行检查",
    );
    assert.deepEqual(
      await page.evaluate(() => window.scheduleExclusionsQA.hub.getState().schedules[0].exclusions),
      saved.exclusions,
    );
    await page.getByRole("button", { name: "编辑 项目例行检查", exact: true }).click();
    await advanced.click();
    await page.setViewportSize({ width: 420, height: 1000 });
    await configure.scrollIntoViewIfNeeded();
    await noOverflow("compact-task-small", dialog);
    await dialog.getByText("已设置 4 条规则", { exact: true }).waitFor();
    await capture("14-compact-task-small");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    checks.push(
      "无效规则关闭子弹窗后仍显示错误并阻止任务保存，重新进入自动定位错误类型；20 条上限跨页签统一计算；删除恢复添加按钮焦点；减少动态效果下分层关闭仍恢复入口焦点；取消任务丢弃本轮规则修改并保留原有持久数据",
    );
    assert.deepEqual(errors, []);
    await writeFile(
      join(output, "ui-checks.json"),
      JSON.stringify(
        {
          url,
          checks,
          errors,
          screenshots,
          scope: "生产 React 组件与真实调度保存逻辑；隔离 localStorage 与原生通知桥；未启动 Agent",
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ checks, errors }, null, 2));
  } catch (error) {
    await capture("failure");
    console.error("PAGE ERRORS", errors);
    throw error;
  } finally {
    const video = page.video();
    await context.close();
    await video.saveAs(join(output, "schedule-exclusions-demo.webm"));
    await rm(videoDirectory, { recursive: true, force: true });
    await browser.close();
    await vite.close();
  }
}
