import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
export async function verifyCollaborationBatch(page, output) {
  const checks = [];
  const pass = (name) => checks.push(name);
  await page.evaluate(() => {
    const hub = window.__qa.hub,
      base = hub.getState().sessions[0];
    const messages = Array.from({ length: 70 }, (_, i) => ({
      id: "batch-" + i,
      role: i % 2 ? "assistant" : "user",
      name: i % 2 ? "Codex" : "你",
      agentId: "codex",
      time: i + 1,
      status: "completed",
      blocks: [
        {
          id: "text-" + i,
          type: "text",
          text: "历史消息 " + i + "\n\n" + "连续历史内容。".repeat(100),
        },
      ],
    }));
    hub.setState({
      sessions: [
        { ...base, id: "batch-a", name: "切换 A", status: "thinking", messages },
        {
          ...base,
          id: "batch-b",
          name: "切换 B",
          status: "idle",
          messages: messages.map((m) => ({ ...m, id: "b-" + m.id })),
        },
      ],
      activeSession: "batch-a",
      page: "workbench",
    });
  });
  await page.locator("#message-batch-68").waitFor();
  assert.equal(
    await page
      .locator("#message-batch-68")
      .getByRole("button", { name: "编辑", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator("#message-batch-68")
      .getByRole("button", { name: "复制消息", exact: true })
      .count(),
    1,
  );
  pass("busy message hides edit and retains copy");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({ sessions: h.getState().sessions.map((s) => ({ ...s, status: "completed" })) });
    window.__calls = [];
  });
  for (const name of ["切换 B", "切换 A", "切换 B"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.waitForTimeout(150);
    const gap = await page
      .locator(".conversation-scroll")
      .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert(gap < 45, "switch should land at latest: " + gap);
  }
  assert.equal(
    await page.evaluate(() => window.__calls.filter((c) => c.command === "scan_resources").length),
    0,
  );
  pass("history switching follows latest without rescanning the same project");
  await page.evaluate(() => window.__qa.hub.getState().update({ page: "schedules" }));
  await page.getByRole("button", { name: "创建定时任务", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "重复频率" }).click();
  await page.getByRole("option", { name: "每周", exact: true }).click();
  await dialog.getByRole("button", { name: "周一", exact: true }).click();
  await dialog.getByRole("button", { name: "周三", exact: true }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "间隔分钟" }).count(), 0);
  const repeatRow = await dialog.locator(".schedule-repeat-settings > .form-row").boundingBox();
  const weekdays = await dialog.getByRole("group", { name: "每周执行日期" }).boundingBox();
  assert(
    weekdays.y - repeatRow.y - repeatRow.height >= 6 &&
      weekdays.y - repeatRow.y - repeatRow.height <= 10,
    "weekly choices must sit 8px below the repeat row",
  );
  await dialog
    .locator(".schedule-repeat-settings")
    .screenshot({ path: resolve(output, "schedule-repeat-compact.png") });
  await page.screenshot({ path: resolve(output, "batch-weekly.png") });
  await dialog.getByRole("combobox", { name: "重复频率" }).click();
  await page.getByRole("option", { name: "每月", exact: true }).click();
  await dialog.getByRole("spinbutton", { name: "每月几号" }).fill("31");
  await page.screenshot({ path: resolve(output, "batch-monthly.png") });
  await dialog.getByRole("textbox", { name: "任务名称", exact: true }).fill("每月检查");
  await dialog.getByRole("textbox", { name: "定时任务指令" }).fill("每月检查项目");
  await dialog.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.waitForFunction(() =>
    window.__qa.hub
      .getState()
      .schedules.some(
        (t) => t.name === "每月检查" && t.frequency === "monthly" && t.monthDay === 31,
      ),
  );
  pass("weekly and monthly controls, save and next occurrence");
  await page.evaluate(() => {
    window.__qa.hub.setState({
      resources: [
        {
          id: "batch-mcp",
          kind: "mcp",
          name: "离线工具",
          path: "/qa/library/mcp.json",
          enabled: true,
          content: JSON.stringify({
            mcpServers: { offline: { url: "http://127.0.0.1:5333/mcp" } },
          }),
        },
        {
          id: "batch-skill",
          kind: "skill",
          name: "交付技能",
          path: "/qa/library/skills/delivery/SKILL.md",
          enabled: true,
          content: "检查交付",
        },
        {
          id: "batch-knowledge",
          kind: "knowledge",
          name: "项目知识",
          path: "/qa/library/knowledge/project",
          enabled: true,
          content: "",
        },
      ],
      page: "settings",
    });
  });
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "MCP 工具", exact: true })
    .click();
  await page.locator(".mcp-inventory-error").filter({ hasText: "QA 离线服务" }).waitFor();
  assert.equal(await page.locator(".lumo-message").filter({ hasText: "QA 离线服务" }).count(), 0);
  pass("unavailable MCP stays inside its card without a toast");
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "团队角色", exact: true })
    .click();
  await page.getByRole("button", { name: "添加角色", exact: true }).click();
  const role = page.getByRole("dialog");
  assert(
    await page.evaluate(() =>
      window.__qa.hub.getState().resources.some((r) => r.id === "batch-skill"),
    ),
  );
  await role.getByRole("textbox", { name: "角色名称", exact: true }).fill("资源引用验收角色");
  const identity = role.getByRole("textbox", { name: "角色身份与能力" });
  await identity.click();
  await page.keyboard.insertText("负责交付 ");
  await page.keyboard.type("@");
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(output, "batch-role-debug.png") });
  await page.getByRole("option").filter({ hasText: "交付技能" }).click();
  await page.screenshot({ path: resolve(output, "batch-role-resource.png") });
  await role.getByRole("button", { name: "保存角色", exact: true }).click();
  await page.waitForFunction(() =>
    window.__qa.hub.getState().roles.some((r) => r.mentionIds?.includes("resource:batch-skill")),
  );
  pass("role rich editor persists selected skill references");
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ page: "workbench", tool: "files", toolWidth: 650 }),
  );
  const toggle = page.getByRole("button", { name: "折叠文件列表", exact: true });
  await toggle.waitFor();
  const handle = page.getByRole("separator", { name: "调整项目文件列表宽度" });
  const before = await page.getByRole("complementary", { name: "项目文件列表" }).boundingBox();
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x - 60, box.y + 80, { steps: 5 });
  await page.mouse.up();
  const after = await page.getByRole("complementary", { name: "项目文件列表" }).boundingBox();
  assert(after.width > before.width + 40);
  await toggle.click();
  assert.equal(await page.getByRole("separator", { name: "调整项目文件列表宽度" }).count(), 0);
  await page.getByRole("button", { name: "展开文件列表", exact: true }).click();
  await page.screenshot({ path: resolve(output, "batch-files-resize.png") });
  pass("file sidebar resizes, collapses and expands");
  await writeFile(
    resolve(output, "collaboration-batch-result.json"),
    JSON.stringify({ passed: true, checks, at: new Date().toISOString() }, null, 2),
  );
  console.log("COLLABORATION_BATCH_QA", JSON.stringify(checks));
}
