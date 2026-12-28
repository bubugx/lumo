import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { chromium, webkit } from "playwright";

const output = resolve(process.env.LUMO_MESSAGE_QA_OUTPUT || "work/qa/message-mentions");
await mkdir(output, { recursive: true });
const prose =
  "让加载提示融入页面背景，使用 @unslop 和 @架构 说明进行检查。\n\n@Merlin 排查助手分析一下。查看 @设计 说明.md 和 @src/，保留历史引用 @old-skill。\n\n邮箱 user@example.com、`@literal`、@scope/package 和 [@link](https://example.com) 保持原样。";
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{App}from'./App';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'./pet.less';import'./quick-starts.less';import'@lumo/ui/style.less';
const prose=${JSON.stringify(prose)};
const question={id:'tag-question',role:'user',name:'你',time:Date.now(),status:'completed',mentionIds:['resource:ui-skill','resource:ui-guide','a2a:merlin','file:/qa/设计 说明.md','directory:/qa/src/'],blocks:[{id:'question-text',type:'text',text:prose}]};
const reply={id:'tag-reply',role:'assistant',name:'Codex',agentId:'codex',time:Date.now(),status:'completed',blocks:[{id:'reply-text',type:'text',text:'已调整加载提示的布局，Agent 正文中的 @assistant 保持原样。'}]};
const session={id:'tag-session',name:'会话引用样式',created:Date.now(),workspaceId:'project',agentId:'codex',profileId:'',roleIds:[],contextIds:[],nativeIds:{},mode:'single',status:'completed',messages:[question,reply]};
useHub.setState({ready:true,page:'workbench',activeSession:session.id,activeWorkspace:'project',init:async()=>{},scan:async()=>{},save:async()=>{},sessions:[session],workspaces:[{id:'project',name:'Lumo',path:'/qa'}],detections:[{id:'codex',installed:true}],plugins:[],resources:[{id:'ui-skill',name:'unslop',kind:'skill',path:'/qa/unslop/SKILL.md',content:'验收用技能'},{id:'ui-guide',name:'架构 说明',kind:'knowledge',path:'/qa/guide.md',content:'验收用规范'}],activityFloatEnabled:false});
useHub.setState((state)=>({agents:[...state.agents,{id:'merlin',name:'Merlin 排查助手',protocol:'a2a',a2a:{url:'https://example.com/a2a',version:'1.0',binding:'JSONRPC',streaming:false}}]}));
window.messageUI={theme:value=>document.documentElement.dataset.theme=value,text:(text,mentionNames)=>useHub.setState({sessions:[{...session,messages:[{...question,mentionNames,blocks:[{id:'question-text',type:'text',text}]},reply]}]})};
createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
`;
const target = process.env.LUMO_MESSAGE_QA_URL;
const vite = target
  ? undefined
  : await createServer({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: Number(process.env.LUMO_MESSAGE_QA_PORT || 1498),
        strictPort: true,
      },
      plugins: [
        {
          name: "message-reference-fixture",
          enforce: "pre",
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx")) return source;
            if (id === resolve("apps/desktop/src/lib/bridge.ts"))
              return code.replace(
                "export const desktop = isLumoDesktop();",
                "export const desktop = false;",
              );
          },
        },
      ],
    });
await vite?.listen();
const url = target || vite.resolvedUrls.local[0];
console.log("MESSAGE_QA_URL " + url);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const engine = process.env.LUMO_MESSAGE_QA_ENGINE || "chromium";
  const browser = await (engine === "webkit" ? webkit : chromium).launch({
    headless: true,
    ...(engine === "chromium" ? { channel: "chrome" } : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    recordVideo: { dir: output, size: { width: 1440, height: 940 } },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const result = { passed: false, fixtureOnly: true, engine, checks: [], measurements: [] };
  try {
    await page.goto(url);
    const user = page.locator(".message.user");
    await user.locator(".message-mention").first().waitFor();
    assert.deepEqual(await user.locator(".message-mention").allTextContents(), [
      "@unslop",
      "@架构 说明",
      "@Merlin 排查助手",
      "@设计 说明.md",
      "@src/",
      "@old-skill",
    ]);
    assert.equal(await page.locator(".message.assistant .message-mention").count(), 0);
    result.checks.push(
      "发送后的中英文、空格、文件及目录引用保持完整；邮箱、代码、链接及 Agent 正文不误标",
    );
    const editor = page.locator(".composer .tiptap:visible");
    await editor.fill("@");
    const popup = page.getByRole("listbox", { name: "引用与命令建议" });
    await popup.getByRole("option", { name: /unslop/ }).click();
    await editor.locator(".member-mention").waitFor();
    const previewNotice = page.locator(".lumo-message");
    if (await previewNotice.count()) await previewNotice.getByRole("button").click();
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => window.messageUI.theme(value), theme);
      const measurement = await user
        .locator(".message-mention")
        .first()
        .evaluate((node) => {
          const style = getComputedStyle(node);
          const body = getComputedStyle(node.closest(".markdown"));
          return {
            fontSize: style.fontSize,
            bodyFontSize: body.fontSize,
            weight: style.fontWeight,
            padding: style.padding,
            background: style.backgroundColor,
            color: style.color,
            border: style.borderColor,
            radius: style.borderRadius,
          };
        });
      assert.equal(measurement.weight, "400");
      assert.equal(measurement.radius, "4px");
      assert(parseFloat(measurement.fontSize) < parseFloat(measurement.bodyFontSize));
      const editorStyle = await editor.locator(".member-mention").evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          color: style.color,
          background: style.backgroundColor,
          radius: style.borderRadius,
          weight: style.fontWeight,
        };
      });
      assert.equal(editorStyle.color, measurement.color);
      assert.equal(editorStyle.background, measurement.background);
      assert.equal(editorStyle.radius, measurement.radius);
      assert.equal(editorStyle.weight, measurement.weight);
      await page.screenshot({
        path: join(output, `desktop-reference-tags-${theme}-${engine}.png`),
      });
      result.measurements.push({ theme, ...measurement });
    }
    result.checks.push("明暗主题中，正文与输入框共用浅底、细边框、4px 圆角和正常字重的标签样式");
    await page.evaluate(() =>
      window.messageUI.text("@Merlin 历史助手分析一下。", ["Merlin 历史助手"]),
    );
    await user.getByText("@Merlin 历史助手", { exact: true }).waitFor();
    assert.deepEqual(await user.locator(".message-mention").allTextContents(), [
      "@Merlin 历史助手",
    ]);
    result.checks.push("旧消息可通过 Agent ID 查找名称，已保存的引用沿用发送时的名称");
    await page.setViewportSize({ width: 1050, height: 700 });
    const longName = "@" + "reference-".repeat(80) + "end";
    await page.evaluate((text) => window.messageUI.text(text), "长引用 " + longName);
    const long = user.locator(".message-mention").filter({ hasText: longName });
    await long.waitFor();
    const bounds = await long.boundingBox();
    assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 1050);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    result.checks.push("1050px 窗口中长引用自动换行，无横向溢出");
    assert.deepEqual(errors, []);
    result.checks.push("页面脚本错误为 0");
    result.passed = true;
    for (const check of result.checks) console.log("PASS", check);
  } catch (error) {
    await page.screenshot({ path: join(output, `desktop-reference-tags-failure-${engine}.png`) });
    throw error;
  } finally {
    const video = page.video();
    await context.close();
    await video?.saveAs(join(output, `desktop-reference-tags-${engine}.webm`));
    await video?.delete();
    await browser.close();
    await vite?.close();
    await writeFile(
      join(output, `desktop-reference-tags-${engine}.json`),
      JSON.stringify(result, null, 2),
    );
  }
}
