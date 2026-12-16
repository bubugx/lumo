import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
export async function verifySessionTitles(page, output) {
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      sessions: h.getState().sessions.map((s) => ({
        ...s,
        name: "新的任务",
        titleStatus: "pending",
        messages: [],
        status: "idle",
      })),
    });
    window.__titleJob = h.getState().send("请基于当前项目进行分析评审，识别架构问题并提出重构方案");
  });
  await page.waitForFunction(() => window.__request);
  await page.locator(".chat-open").getByText("新的任务", { exact: true }).waitFor();
  assert(await page.evaluate(() => window.__request.requestTitle === true));
  assert(await page.evaluate(() => !window.__request.instructions.includes("lumo-title")));
  await page.evaluate(() => {
    const r = window.__request;
    window.__qa.event({
      sessionId: r.sessionId,
      runId: r.runId,
      kind: "session_title",
      data: { title: "客户端架构评审与重构" },
    });
    window.__qa.event({
      sessionId: r.sessionId,
      runId: r.runId,
      kind: "text",
      data: { id: "answer", text: "将核对模块职责、依赖关系与可验证的改造步骤。" },
    });
    window.__qa.event({
      sessionId: r.sessionId,
      runId: r.runId,
      kind: "done",
      data: { status: "completed" },
    });
  });
  await page.getByRole("button", { name: "客户端架构评审与重构", exact: true }).waitFor();
  assert(!(await page.locator(".messages").innerText()).includes("lumo-title"));
  await page.evaluate(async () => {
    await window.__titleJob;
    await window.__qa.hub.getState().save();
  });
  assert(
    await page.evaluate(
      () =>
        window.__calls.filter((c) => c.command === "save_state").at(-1).args.snapshot.sessions[0]
          .titleStatus === "generated",
    ),
  );
  await page.screenshot({ path: resolve(output, "agent-generated-title.png") });
  await page.evaluate(() => {
    const h = window.__qa.hub;
    const s = h.getState().newSession("single", "a");
    window.__request = undefined;
    window.__titleJob = h.getState().send("设计记账助手 App");
    h.getState().renameSession(s.id, "我手动命名的会话");
  });
  await page.waitForFunction(() => window.__request);
  await page.evaluate(() => {
    const r = window.__request;
    window.__qa.event({
      sessionId: r.sessionId,
      runId: r.runId,
      kind: "session_title",
      data: { title: "记账助手功能规划" },
    });
    window.__qa.event({
      sessionId: r.sessionId,
      runId: r.runId,
      kind: "done",
      data: { status: "completed" },
    });
  });
  await page.getByRole("button", { name: "我手动命名的会话", exact: true }).waitFor();
  await writeFile(
    resolve(output, "session-titles.json"),
    JSON.stringify(
      {
        passed: true,
        agentInstructions: true,
        summaryInSidebar: true,
        noMetadataInBody: true,
        persisted: true,
        manualNameProtected: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS Agent title instructions, concise sidebar summary, hidden metadata, saved title and manual name protection",
  );
}
