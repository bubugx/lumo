import assert from "node:assert/strict";
import { join } from "node:path";

const first = "apps/mobile/MessageChanges.tsx";
const second = "apps/mobile/FileDiff.tsx";
const slow = "apps/mobile/ArtifactViewer.tsx";
const last = "apps/desktop/src/components/settings/remote/project/workspace/native/FileAccess.tsx";
const single = "docs/mobile.md";
const report = ["report.md", "summary.pdf", "table.csv", "slides.pptx"];
const sample = [
  "已完成文件查看器的测试改动。",
  "",
  "参见 [MessageChanges.tsx](apps/mobile/MessageChanges.tsx#L10) 和 [外部说明](https://example.com/docs)。",
  "",
  "```json",
  '{"status":"ready","files":4}',
  "```",
  "",
  ...report.map((file) => `[${file}](reports/${file})`),
].join("\n");

export function createMobileFileDiffFixture(useHub) {
  const message = (id, text, paths) => ({
    id,
    role: "assistant",
    name: "Codex",
    time: Date.now(),
    status: "completed",
    blocks: [{ id: `${id}-text`, type: "text", text }],
    fileChanges: paths.map((path) => ({ path, status: "M", additions: 4, deletions: 1 })),
  });
  useHub.setState({
    sessions: [
      {
        id: "file-diff-qa",
        name: "移动端文件差异验收",
        agentId: "codex",
        directory: "/qa/mobile-diff",
        mode: "single",
        status: "completed",
        created: Date.now(),
        roleIds: [],
        messages: [
          message("diff-batch", sample, [
            first,
            second,
            slow,
            ...Array.from({ length: 63 }, (_, i) => `apps/mobile/fixtures/feature-${i + 1}.tsx`),
            last,
          ]),
          message("diff-single", "已更新移动端说明。", [single]),
        ],
      },
      {
        id: "file-diff-other",
        name: "文件返回前的另一个会话",
        agentId: "codex",
        mode: "single",
        status: "completed",
        created: Date.now() - 1000,
        roleIds: [],
        messages: [message("diff-other", "另一个会话的正文。", [])],
      },
    ],
  });
  const release = Promise.withResolvers();
  const reads = [];
  let updated = false;
  return {
    reads,
    release: release.resolve,
    updateDiff: () => {
      updated = true;
    },
    replaceBatchChanges() {
      const { sessions } = useHub.getState();
      useHub.setState({
        sessions: sessions.map((session) => ({
          ...session,
          messages: session.messages.map((entry) =>
            entry.id === "diff-batch"
              ? { ...entry, fileChanges: entry.fileChanges.slice(0, 4) }
              : entry,
          ),
        })),
      });
    },
    async read({ cwd, path, offset }) {
      assert.equal(cwd, "/qa/mobile-diff");
      reads.push({ path, offset });
      if (path === slow) await release.promise;
      return {
        text: [
          `diff --git a/${path} b/${path}`,
          `--- a/${path}`,
          `+++ b/${path}`,
          `@@ -${offset ? 18 : 1},4 +${offset ? 18 : 1},7 @@`,
          `-// Previous ${path.split("/").pop()} notes`,
          `+// ${path.split("/").pop()} · ${offset ? "第 2 段" : "第 1 段"}`,
          ...(updated && path === first ? ["+// 最新工作区差异"] : []),
          '+import { connection } from "./connection";',
          "+",
          "+export function openFile(path: string) {",
          "+  return connection.request('get_message_diff', { path });",
          "+}",
        ].join("\n"),
        nextOffset: path === first && offset === 0 ? 18 : null,
      };
    },
  };
}

export async function verifyMobileFileDiff({
  page,
  fixture,
  output,
  engine,
  send,
  dispatch,
  sent,
}) {
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const viewer = page.getByTestId("mobile-file-diff");
  const file = (path) => button(`查看变更 ${path}`, viewer);
  const trigger = button("切换变更文件", viewer);
  const close = button("关闭文件差异", viewer);
  const refresh = button("刷新文件差异", viewer);
  const previous = button("上一个变更文件", viewer);
  const next = button("下一个变更文件", viewer);
  const sessionHash = "#/chat/file-diff-qa";
  const otherHash = "#/chat/file-diff-other";
  const expectSession = (hash) => assert.equal(new URL(page.url()).hash, hash);
  await button("切换会话").tap();
  await button("打开会话：文件返回前的另一个会话").tap();
  await page.getByText("另一个会话的正文。", { exact: true }).waitFor();
  await button("切换会话").tap();
  await button("打开会话：移动端文件差异验收").tap();
  await page.getByText("已编辑 67 个文件", { exact: true }).waitFor();
  await page.getByText("+268", { exact: true }).waitFor();
  await page.getByText("JSON", { exact: true }).waitFor();
  await button(`查看变更 ${slow}`).waitFor();
  const fourth = "apps/mobile/fixtures/feature-1.tsx";
  assert.equal(await button(`查看变更 ${fourth}`).count(), 0);
  await button("再显示 64 个文件").tap();
  await button(`查看变更 ${fourth}`).waitFor();
  await button("收起文件列表").tap();
  await button(`查看变更 ${fourth}`).waitFor({ state: "detached" });
  await button(`查看产物 ${report[2]}`).waitFor();
  assert.equal(await button(`查看产物 ${report[3]}`).count(), 0);
  await button("再显示 1 个产物").tap();
  await button(`查看产物 ${report[3]}`).waitFor();
  await button("收起产物").tap();
  await button(`查看产物 ${report[3]}`).waitFor({ state: "detached" });
  await page.screenshot({ path: join(output, `mobile-message-files-${engine}.png`) });
  await page
    .getByText("JSON", { exact: true })
    .evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(output, `mobile-message-markdown-${engine}.png`) });
  await button(`查看变更 ${first}`).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await page.goBack();
  await viewer.waitFor({ state: "hidden" });
  expectSession(sessionHash);
  console.log("PASS: browser Back closes the diff and leaves the original conversation selected");
  await button(`查看变更 ${first}`).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await page.evaluate(() => history.go(-2));
  await viewer.waitFor({ state: "hidden" });
  expectSession(sessionHash);
  console.log("PASS: a browser that skips the same-URL entry still closes the owning preview");
  await button(`查看变更 ${first}`).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await viewer.getByText("变更文件 · 67", { exact: true }).waitFor();
  await viewer.getByText("1 / 67", { exact: true }).waitFor();
  assert.equal(await viewer.getByText("当前工作区与 Git HEAD 的差异").count(), 0);
  assert(await previous.isDisabled(), "there is no file before the first one");
  const compactLayout = async () => {
    const header = viewer.getByTestId("mobile-file-diff-header");
    const content = viewer.getByTestId("mobile-file-diff-content");
    const [surface, titleBar, body, arrow] = await Promise.all(
      [viewer, header, content, next].map((node) => node.boundingBox()),
    );
    assert(Math.abs(titleBar.y - surface.y) <= 1, "the web viewer has no fixed top spacer");
    assert(body.y - titleBar.y <= 105, "the diff starts directly below the compact toolbar");
    assert(arrow.height >= 44 && arrow.width >= 44, "the arrow keeps a full touch target");
  };
  await compactLayout();
  await next.tap();
  await viewer.getByText("+// FileDiff.tsx · 第 1 段", { exact: true }).waitFor();
  await viewer.getByText("2 / 67", { exact: true }).waitFor();
  await previous.tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await button("下一段", viewer).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 2 段", { exact: true }).waitFor();

  await trigger.tap();
  await file("apps/mobile/fixtures/feature-1.tsx").waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.equal(await file(first).getAttribute("aria-current"), "true");
  await page.screenshot({ path: join(output, `mobile-diff-files-${engine}.png`) });
  const readsBeforeSelection = fixture.reads.length;
  await file(first).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 2 段", { exact: true }).waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.equal(
    fixture.reads.length,
    readsBeforeSelection,
    "choosing the current file preserves its page",
  );
  fixture.updateDiff();
  await refresh.tap();
  await viewer.getByText("+// 最新工作区差异", { exact: true }).waitFor();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await viewer.getByText("1 / 67", { exact: true }).waitFor();
  assert.deepEqual(fixture.reads.slice(readsBeforeSelection), [{ path: first, offset: 0 }]);

  await trigger.tap();
  await file("apps/mobile/fixtures/feature-57.tsx").tap();
  await viewer.getByText("60 / 67", { exact: true }).waitFor();
  await next.tap();
  await viewer.getByText("61 / 67", { exact: true }).waitFor();
  await viewer.getByText("+// feature-58.tsx · 第 1 段", { exact: true }).waitFor();
  await trigger.tap();
  await file(last).tap();
  await viewer.getByText("+// FileAccess.tsx · 第 1 段", { exact: true }).waitFor();
  assert.deepEqual(fixture.reads.at(-1), { path: last, offset: 0 });
  assert.equal(await button("回到开头", viewer).count(), 0);
  assert(await next.isDisabled(), "there is no file after the last one");

  await trigger.tap();
  await file(slow).tap();
  await viewer.getByLabel("读取文件差异").waitFor();
  await trigger.tap();
  await file(second).tap();
  await viewer.getByLabel("读取文件差异").waitFor();
  assert.equal(await viewer.getByText("+// FileAccess.tsx · 第 1 段", { exact: true }).count(), 0);
  fixture.release();
  await viewer.getByText("+// FileDiff.tsx · 第 1 段", { exact: true }).waitFor();
  assert.deepEqual(fixture.reads.slice(-2), [
    { path: slow, offset: 0 },
    { path: second, offset: 0 },
  ]);
  assert.equal(
    await viewer.getByText("+// ArtifactViewer.tsx · 第 1 段", { exact: true }).count(),
    0,
  );
  await page.screenshot({ path: join(output, `mobile-diff-selected-${engine}.png`) });
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await compactLayout();
  assert.equal(await viewer.evaluate((node) => node.scrollWidth > node.clientWidth), false);
  await page.setViewportSize(viewport);

  await close.tap();
  await viewer.waitFor({ state: "hidden" });
  assert.equal(await button(`查看变更 ${last}`).count(), 0);
  await button("再显示 64 个文件").tap();
  await button(`查看变更 ${last}`).waitFor();
  await button("收起文件列表").tap();
  await button(`查看变更 ${single}`).tap();
  await viewer.getByText("+// mobile.md · 第 1 段", { exact: true }).waitFor();
  assert.equal(await trigger.count(), 0);
  assert.equal(await next.count(), 0);
  await close.tap();
  await button(`查看变更 ${first}`).tap();
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await close.tap();
  fixture.replaceBatchChanges();
  send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
  await page.getByText("已编辑 4 个文件", { exact: true }).waitFor();
  await button("再显示 1 个文件").tap();
  await button(`查看变更 ${fourth}`).waitFor();
  assert.equal(await button(`查看变更 ${last}`).count(), 0, "earlier pages belong to the old list");
  await button(`查看变更 ${first}`).tap();
  await trigger.tap();
  await file(first).waitFor();
  await page.goBack();
  await file(first).waitFor({ state: "hidden" });
  await viewer.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  expectSession(sessionHash);
  await page.waitForFunction(() => history.state?.overlay);
  await page.goBack();
  await viewer.waitFor({ state: "hidden" });
  expectSession(sessionHash);

  const editor = page.getByRole("textbox", { name: "任务消息", exact: true });
  const draft = "确认返回后发送到原会话";
  const sentMessage = page
    .getByTestId("conversation-message-history")
    .getByText(draft, { exact: true });
  await editor.fill(draft);
  const artifact = page.getByTestId("mobile-artifact-preview");
  await button(`查看产物 ${report[0]}`).tap();
  await artifact.getByText("文件返回验收正文").waitFor();
  await page.goBack();
  await artifact.waitFor({ state: "hidden" });
  expectSession(sessionHash);
  assert.equal(await editor.inputValue(), draft);
  await button("发送消息").tap();
  await sentMessage.waitFor();
  assert.equal(sent()?.sessionId, "file-diff-qa");

  await button(`查看产物 ${report[0]}`).tap();
  await artifact.getByText("文件返回验收正文").waitFor();
  await button("关闭产物预览", artifact).tap();
  await artifact.waitFor({ state: "hidden" });
  await page.goBack();
  await page.getByText("另一个会话的正文。", { exact: true }).waitFor();
  expectSession(otherHash);
  await page.goForward();
  await sentMessage.waitFor();
  expectSession(sessionHash);
  assert.equal(await artifact.count(), 0, "forward should not resurrect a dismissed preview");
  await button("切换会话").tap();
  await button("搜索会话").tap();
  const query = page.getByRole("textbox", { name: "搜索会话", exact: true });
  await query.fill("文件差异验收");
  const searchUrl = page.url();
  await button("管理会话：移动端文件差异验收").tap();
  const management = page.getByRole("dialog", { name: "编辑会话", exact: true });
  await button("重命名", management).tap();
  await management.getByRole("textbox").waitFor();
  await page.goBack();
  assert.equal(page.url(), searchUrl, "browser back closes the rename step without leaving search");
  await button("重命名", management).waitFor();
  await page.waitForFunction(() => history.state?.overlay);
  await page.goBack();
  await management.waitFor({ state: "hidden" });
  assert.equal(page.url(), searchUrl);
  assert.equal(await query.inputValue(), "文件差异验收");
  await page.goBack();
  await query.waitFor({ state: "hidden" });
  expectSession(sessionHash);
  console.log(
    "PASS: Back retreats from rename to management, then restores search with the query before exiting search",
  );
  console.log(
    "PASS: file and artifact navigation, nested Back, draft and send stay in the original chat, and ordinary Back/Forward works after closing the preview",
  );
}
