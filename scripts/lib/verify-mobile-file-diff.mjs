import assert from "node:assert/strict";
import { join } from "node:path";

const first = "apps/mobile/MessageChanges.tsx";
const second = "apps/mobile/FileDiff.tsx";
const slow = "apps/mobile/ArtifactViewer.tsx";
const last = "apps/desktop/src/components/settings/remote/project/workspace/native/FileAccess.tsx";
const single = "docs/mobile.md";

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
          message("diff-batch", "已完成文件查看器的测试改动。", [
            first,
            second,
            slow,
            ...Array.from({ length: 63 }, (_, i) => `apps/mobile/fixtures/feature-${i + 1}.tsx`),
            last,
          ]),
          message("diff-single", "已更新移动端说明。", [single]),
        ],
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

export async function verifyMobileFileDiff({ page, fixture, output, engine }) {
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const viewer = page.getByTestId("mobile-file-diff");
  const file = (path) => button(`查看变更 ${path}`, viewer);
  const trigger = button("切换变更文件", viewer);
  const close = button("关闭文件差异", viewer);
  const refresh = button("刷新文件差异", viewer);
  const previous = button("上一个变更文件", viewer);
  const next = button("下一个变更文件", viewer);
  await button("切换会话").tap();
  await button("打开会话：移动端文件差异验收").tap();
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
  await button("展开其余 57 个文件").tap();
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
  console.log(
    "PASS: compact file header, refresh fetches the current file from the start, direct and paginated file stepping, same-file page retention, stale response, single-file view and reopen",
  );
}
