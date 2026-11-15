import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { starterDocument } from "../../plugins/figma/src/document.js";
export async function verifyDesignReference(page, output) {
  const plugin = {
    id: "lumo.figma",
    enabled: true,
    path: "/qa/figma",
    manifest: JSON.parse(
      await readFile("plugins/figma/lumo.plugin.json", "utf8"),
    ),
    panelHtml: await readFile("plugins/figma/panel.html", "utf8"),
    script: await readFile("plugins/figma/index.js", "utf8"),
  };
  const doc = {
    ...starterDocument("节点引用验收"),
    id: "qa-design",
    revision: 1,
    updatedAt: Date.now(),
  };
  const title = Object.values(doc.nodes).find((n) => n.name === "主标题");
  await page.evaluate(
    ({ plugin, doc }) => {
      window.__qaDesign = doc;
      const h = window.__qa.hub;
      h.getState().update({
        plugins: [plugin],
        tool: "files",
        pluginId: plugin.id,
        pluginSurface: "tool",
        toolWidth: 800,
        sidebarCollapsed: true,
      });
    },
    { plugin, doc },
  );

  const frame = page.frameLocator('iframe[title="Design"]');
  await frame.getByRole("heading", { name: "把想法放上画布。" }).waitFor();
  await frame
    .getByRole("button", { name: "打开设计稿 节点引用验收", exact: true })
    .first()
    .click();
  await frame
    .locator(".save-indicator")
    .filter({ hasText: "已保存" })
    .waitFor();
  await page.evaluate(() => {
    window.__qaSaveDelay = 800;
    window.__qaSaveCount = 0;
  });
  await frame
    .getByRole("button", { name: "选择页面或节点加入对话", exact: true })
    .first()
    .click();
  const start = Date.now();
  await frame
    .locator(".layer-name")
    .filter({ hasText: "主标题" })
    .first()
    .click();
  const chip = page.locator(".composer .design-reference-open");
  await chip.waitFor();
  const visibleMs = Date.now() - start;
  await chip.getByLabel("正在关联设计节点").waitFor();
  await page.getByRole("textbox", {name:"任务输入",exact:true}).fill("请调整这个节点");
  assert.equal(await page.getByRole("button",{name:"发送任务",exact:true}).isDisabled(),true);
  assert.equal(
    (await page
      .getByRole("textbox", { name: "任务输入", exact: true })
      .innerText()).trim(),
    "请调整这个节点",
  );
  await chip.getByLabel("正在关联设计节点").waitFor({ state: "hidden" });
  const readyMs = Date.now() - start;
  assert.ok(visibleMs < readyMs - 300, "节点按钮应在慢保存完成前可见");
  const context = await page.evaluate(
    () => window.__qa.hub.getState().sessions[0].pluginContexts[0],
  );
  assert.equal(context.scope.nodeId, title.id);
  await frame
    .locator(".layer-name")
    .filter({ hasText: "品牌" })
    .first()
    .click();
  await chip.click();
  await frame.getByLabel("图层名称", { exact: true }).waitFor();
  assert.equal(
    await frame.getByLabel("图层名称", { exact: true }).inputValue(),
    "主标题",
  );
  await page
    .getByRole("textbox", { name: "任务输入", exact: true })
    .fill("请调整这个节点");
  await page.screenshot({ path: resolve(output, "design-reference-chip.png") });
  await page.evaluate(()=>{window.__qaSaveDelay=0;window.__autoComplete=true});
  await page.getByRole("button",{name:"发送任务",exact:true}).click();
  await page.locator(".message.user .design-reference-open").waitFor();
  await page.waitForFunction(()=>window.__request?.instructions?.includes("design_document"));
  const sent=await page.evaluate(()=>({user:window.__qa.hub.getState().sessions[0].messages.find(m=>m.role==='user'),request:window.__request}));
  assert.equal(sent.user.blocks[0].text,"请调整这个节点");
  assert.deepEqual(sent.user.mentionIds,["design:"+context.id]);
  assert.ok(sent.request.instructions.includes(title.id));
  assert.equal(await page.locator(".message.user").getByText("tools_search",{exact:false}).count(),0);
  const timing = await page.evaluate(() => ({
    paint: performance
      .getEntriesByName("lumo.design-reference.chip-paint")
      .map((e) => e.duration),
    persist: performance
      .getEntriesByName("lumo.design-reference.persist")
      .map((e) => e.duration),
  }));
  await writeFile(
    resolve(output, "design-reference-timing.json"),
    JSON.stringify(
      { adapterSaveDelayMs: 800, visibleMs, readyMs, ...timing },
      null,
      2,
    ),
  );
  console.log(
    "PASS 真实 Design 插件选节点→紧凑按钮→保存就绪→点击定位；消息历史保留节点按钮",
    JSON.stringify({ visibleMs, readyMs, ...timing }),
  );
}
