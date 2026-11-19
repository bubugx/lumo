import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

// Production Expo export connected to the actual native host, no RPC adapters.
export async function verifyRemoteMobile({
  link,
  output,
  pass,
  stopHost,
  startHost,
}) {
  const root = resolve("apps/mobile/dist");
  const server = createServer(async (req, res) => {
    try {
      let path = resolve(
        root,
        "." + new URL(req.url, "http://localhost").pathname,
      );
      if (path !== root && !path.startsWith(root + "/")) throw Error("path");
      if (path === root) path = join(root, "index.html");
      res.setHeader(
        "Content-Type",
        {
          ".js": "text/javascript",
          ".html": "text/html",
          ".ttf": "font/ttf",
          ".css": "text/css",
        }[extname(path)] || "application/octet-stream",
      );
      res.end(await readFile(path));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  try {
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    await context.addInitScript((link) => {
      localStorage.setItem("lumo.telemetry", "false");
      if (!localStorage.getItem("remote-qa-seeded")) {
        localStorage.setItem("lumo.pairing", link);
        localStorage.setItem("remote-qa-seeded", "true");
      }
    }, link);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/#/device`);
    await page.getByText("你的桌面，已连接", { exact: true }).waitFor();
    await page.getByText("后台任务", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "后台任务 Agent", exact: true })
      .click();
    await page.getByRole("radio", { name: "本机协议验收", exact: true }).waitFor();
    await page.screenshot({path: join(output, "mobile-selector-open.png"), fullPage: true});
    await page
      .getByRole("radio", { name: "本机协议验收", exact: true })
      .click();
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({
      path: join(output, "mobile-compact-overview.png"),
      fullPage: true,
    });
    const heading=await page.getByText('后台任务',{exact:true}).boundingBox();
    const submit=await page.getByRole('button',{name:'提交后台任务',exact:true}).boundingBox();
    await page.screenshot({path:join(output,'mobile-task-form.png'),clip:{x:12,y:heading.y-6,width:351,height:submit.y+submit.height-heading.y+12}});
    const selector=page.getByRole('button',{name:'后台任务项目',exact:true});
    const previous=await selector.evaluate(el=>{const value=el.firstElementChild;const text=value.textContent;value.textContent='用于后台远程工作的非常长的项目名称';return text;});
    const bounds=await selector.boundingBox();
    assert(bounds.width<180&&bounds.height===40,'long name must retain compact selector bounds');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:join(output,'mobile-selector-long-name.png'),clip:{x:12,y:heading.y-6,width:351,height:submit.y+submit.height-heading.y+12}});
    await selector.evaluate((el,value)=>{el.firstElementChild.textContent=value},previous);
    pass('下拉框展开可选择，长名称布局保持同高对齐且不挤压箭头');
    const inputBounds = await page
      .getByLabel("后台任务内容", { exact: true })
      .boundingBox();
    assert(
      inputBounds.y + inputBounds.height < 667,
      "small-screen task input should fit without scrolling",
    );
    await page
      .getByLabel("后台任务内容", { exact: true })
      .fill("从手机页面提交的后台工作");
    await page
      .getByRole("button", { name: "提交后台任务", exact: true })
      .click();
    await page
      .getByText("电脑已保存并受理任务，可以离开此页面。", { exact: true })
      .waitFor();
    await page
      .getByText("RECOVERY_COMPLETE", { exact: true })
      .first()
      .waitFor();
    pass("手机生产页面通过真实中继提交任务并显示完成结果");
    await page
      .getByLabel("后台任务内容", { exact: true })
      .fill("APPROVE_REMOTE");
    await page
      .getByRole("button", { name: "提交后台任务", exact: true })
      .click();
    await page.getByText("echo REMOTE_APPROVAL", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "允许", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(output, "mobile-approval.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "允许", exact: true }).click();
    await page.getByText("REMOTE_APPROVAL_ACCEPTED", { exact: true }).waitFor();
    await page.getByLabel("后台任务内容", { exact: true }).fill("ASK_REMOTE");
    await page
      .getByRole("button", { name: "提交后台任务", exact: true })
      .click();
    await page
      .getByLabel("选择这次任务的执行方式", { exact: true })
      .fill("仅验证");
    await page.getByRole("button", { name: "提交回答", exact: true }).click();
    await page.getByText("REMOTE_ANSWER:仅验证", { exact: true }).waitFor();
    pass("手机页面展示具体审批命令和问题，真实子进程收到允许决定与回答");
    const toggle = page.getByRole("switch", {
      name: "接电时保持远程可用",
      exact: true,
    });
    await toggle.click();
    await page.waitForFunction(() => {
      const el = document.querySelector(
        'input[aria-label="接电时保持远程可用"]',
      );
      return el && !el.checked && !el.disabled;
    });
    await toggle.click();
    await page.waitForFunction(() => {
      const el = document.querySelector(
        'input[aria-label="接电时保持远程可用"]',
      );
      return el && el.checked && !el.disabled;
    });
    await page
      .getByText("后台运行中 · 可以熄屏和锁屏", { exact: true })
      .waitFor();
    pass("手机开关可修改真实电脑的电源保护配置");
    for (const [width, height] of [
      [375, 667],
      [430, 932],
      [852, 393],
    ]) {
      await page.setViewportSize({ width, height });
      await page
        .getByText("离开电脑后工作", { exact: true })
        .scrollIntoViewIfNeeded();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        "horizontal page overflow",
      );
      await page.screenshot({
        path: join(output, `mobile-${width}x${height}.png`),
        fullPage: true,
      });
    }
    pass("手机页面在小屏、大屏和横屏均可操作且无页面水平溢出");
    await stopHost();
    await page
      .getByText("以下为上次在线配置，不代表电脑当前状态。", { exact: true })
      .waitFor();
    assert(await toggle.isDisabled());
    assert(
      await page
        .getByRole("button", { name: "唤醒电脑", exact: true })
        .isDisabled(),
    );
    await page.reload();
    await page
      .getByText("以下为上次在线配置，不代表电脑当前状态。", { exact: true })
      .waitFor();
    await page
      .getByText("离开电脑后工作", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(output, "mobile-offline.png"),
      fullPage: true,
    });
    pass("手机离线和刷新后保留设备配置，并明确禁用无桥接器的唤醒");
    await startHost();
    await page
      .getByText("你的桌面，已连接", { exact: true })
      .waitFor({ timeout: 60000 });
    await page.getByText("REMOTE_ANSWER:仅验证", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    pass("手机页面在电脑重启后自动恢复连接和原生任务历史，无 JS 页面异常");
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}
