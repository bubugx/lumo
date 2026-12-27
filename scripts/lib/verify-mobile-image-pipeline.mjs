import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createMobileImageFixture(useHub) {
  const session = (id, name, messages) => ({
    id,
    name,
    renamed: true,
    agentId: "codex",
    workspaceId: "image-project",
    profileId: "",
    mode: "single",
    permissionMode: "ask",
    status: "completed",
    nativeIds: {},
    roleIds: [],
    created: Date.now(),
    messages,
  });
  useHub.setState({
    scan: async () => {},
    libraryRoot: "/qa",
    workspaces: [{ id: "image-project", name: "图片验收", path: "/qa" }],
    sessions: [
      session("image-conversation", "多图分页读取", [
        {
          id: "image-message",
          role: "assistant",
          name: "Codex",
          time: Date.now(),
          status: "completed",
          blocks: [{ id: "image-text", type: "text", text: "多张图片通过加密中继分片读取。" }],
          attachments: Array.from({ length: 8 }, (_, index) => ({
            id: `image-${index}`,
            name: `压力图-${index + 1}.png`,
            mime: "image/png",
            size: 400_000,
            path: `/qa/image-${index}.png`,
          })),
        },
      ]),
      session("image-other", "切换用会话", [
        {
          id: "other",
          role: "assistant",
          name: "Codex",
          time: Date.now(),
          status: "completed",
          blocks: [{ id: "other-text", type: "text", text: "切回原会话检查图片缓存。" }],
        },
      ]),
    ],
  });
}

export async function verifyMobileImagePipeline({ page, smoke, output, engine }) {
  const result = { passed: false, engine, fixtureOnly: true, checks: [] };
  const pass = (name, details = {}) => {
    result.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const loadedImages = async () => {
    await page.waitForFunction(
      () => {
        const images = [
          ...document.querySelectorAll('[role="button"][aria-label^="查看大图：压力图-"] img'),
        ];
        return (
          images.length === 8 &&
          images.every((image) => image.complete && image.naturalWidth === 400)
        );
      },
      undefined,
      { timeout: 30_000 },
    );
  };
  try {
    assert.ok(smoke.image.length > 196608, "fixture must span encrypted pages");
    await button("切换会话").click();
    await button("打开会话：切换用会话").click();
    await page.getByText("切回原会话检查图片缓存。", { exact: true }).waitFor();
    await button("切换会话").click();
    await button("打开会话：多图分页读取").click();
    await page.getByRole("dialog", { name: "会话列表", exact: true }).waitFor({ state: "hidden" });
    await loadedImages();
    assert.equal(smoke.media.length, 8);
    assert.equal(new Set(smoke.media.map((args) => args.reference)).size, 8);
    pass("8 张分页图片均能解码，每张图片只触发一次宿主解码", {
      images: 8,
      base64BytesPerImage: smoke.image.length,
      nativeDecodes: smoke.media.length,
    });
    await page.screenshot({ path: join(output, `mobile-image-thumbnails-${engine}.png`) });
    await button("查看大图：压力图-1.png").click();
    const large = page.getByRole("img", { name: "大图：压力图-1.png", exact: true });
    await large.waitFor();
    await large.evaluate(
      (image) =>
        new Promise((resolve, reject) => {
          if (image.complete && image.naturalWidth) resolve();
          else {
            image.onload = resolve;
            image.onerror = reject;
          }
        }),
    );
    assert.equal(smoke.media.length, 9);
    await page.screenshot({ path: join(output, `mobile-image-preview-${engine}.png`) });
    await page.goBack();
    await large.waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).hash, "#/chat/image-conversation");
    await loadedImages();
    await button("查看大图：压力图-1.png").click();
    await large.waitFor();
    assert.equal(smoke.media.length, 9);
    await button("关闭图片预览").click();
    pass("浏览器返回关闭大图并留在原会话，重开复用缓存", { nativeDecodes: smoke.media.length });
    for (const name of ["切换用会话", "多图分页读取"]) {
      await button("切换会话").click();
      await button(`打开会话：${name}`).click();
      await page
        .getByRole("dialog", { name: "会话列表", exact: true })
        .waitFor({ state: "hidden" });
    }
    await loadedImages();
    assert.equal(smoke.media.length, 9);
    pass("离开会话后返回，8 张图片复用缓存且没有重复宿主读取");
    assert.equal(await button("重新加载图片").count(), 0);
    result.passed = true;
  } catch (error) {
    await page.screenshot({ path: join(output, `mobile-image-failure-${engine}.png`) });
    console.log(
      JSON.stringify(
        { nativeReads: smoke.media, body: await page.locator("body").innerText() },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await writeFile(
      join(output, `mobile-image-verification-${engine}.json`),
      JSON.stringify(result, null, 2) + "\n",
    );
  }
}
