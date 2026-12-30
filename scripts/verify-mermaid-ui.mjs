import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const output = resolve(process.env.LUMO_MERMAID_QA_OUTPUT || "work/qa/mermaid");
const baseline = process.argv.includes("--baseline");
await mkdir(output, { recursive: true });
const diagram = `flowchart LR
  subgraph Client["客户端团队（wxa_lite_app）"]
    A["合入 trunk_private"] --> B["提交变更<br>自动触发检查"]
  end
  subgraph Bot["自动化同步流水线 / Bot"]
    C["同步分支<br/>准备构建"] --> D{"检查通过？"}
    D -->|通过| E["发布候选包<br />等待验收"]
  end
  subgraph Owner["开发者工具研发（Owner）"]
    F["适配 L4<br>确认版本"] --> G["复核变更"]
  end
  subgraph QA["测试与质量体系"]
    H["回归测试<br>检查连线与标签"] --> I["发布放行"]
  end
  B --> C
  E --> F
  G --> H
  D -->|失败| A
  I --> E`;
const source = `
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{MessageMarkdown}from'./components/MessageMarkdown';import{ArtifactPreview}from'./components/ArtifactPreview';import{Modal}from'./components/Modal';import{ImagePreviewDialog}from'./components/ImagePreviewDialog';import{MermaidDiagram}from'@lumo/ui/mermaid';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const source=${JSON.stringify(diagram)};
window.mermaidQA={source};
function App(){const[extra,setExtra]=useState(false),[nested,setNested]=useState(false),[text,setText]=useState(source);return <main style={{padding:24,maxWidth:1280,margin:'0 auto'}}>
<div style={{display:'flex',gap:16}}><button onClick={()=>document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark'}>切换主题</button><button onClick={()=>setExtra(v=>!v)}>第二张图</button><button onClick={()=>setText('flowchart LR; Updated[更新后的开始] --> End[完成]')}>更新消息</button><button onClick={()=>setText('flowchart LR; A[未闭合')}>无效消息</button></div>
<button onClick={()=>setText('%%{init: {"htmlLabels": true}}%%\\n'+source)}>HTML 标签</button>
<button onClick={()=>setNested(true)}>弹窗内流程图</button>
<ImagePreviewDialog name="图片样例" trigger={<button>打开图片样例</button>}><img src="/agent-logos/codex.png" alt="图片样例"/></ImagePreviewDialog>
<h2>流程图会话</h2><MessageMarkdown text={'说明：同步、适配和发布流程。\\n\\n\x60\x60\x60mermaid\\n'+text+'\\n\x60\x60\x60'}/>
<section aria-label="Markdown 文件预览"><ArtifactPreview cwd="" path="architecture.md" content={'\x60\x60\x60mermaid\\n'+text+'\\n\x60\x60\x60\\n\\n\x60\x60\x60js\\nconst answer = 42;\\n\x60\x60\x60'}/></section>
{nested&&<Modal title="会话预览" onClose={()=>setNested(false)}><MessageMarkdown text={'\x60\x60\x60mermaid\\n'+text+'\\n\x60\x60\x60'}/></Modal>}
{extra&&<MermaidDiagram source={'sequenceDiagram\\nAlice->>Bob: 中文消息\\nBob-->>Alice: 已收到'}/>}
</main>};createRoot(document.getElementById('root')).render(<App/>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_MERMAID_QA_PORT || 1495),
    strictPort: true,
  },
  plugins: [
    {
      name: "mermaid-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (
          baseline &&
          ["packages/ui/mermaid.tsx", "packages/ui/mermaid-theme.ts"].some((p) => id === resolve(p))
        )
          return execFileSync("git", ["show", "HEAD:" + id.slice(process.cwd().length + 1)], {
            encoding: "utf8",
          });
      },
      transformIndexHtml(html) {
        return html.replace("__TAURI_STYLE_NONCE__", "mermaid-qa-nonce");
      },
    },
  ],
});
await vite.listen();
console.log("MERMAID_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1400, height: 940 },
    reducedMotion: "reduce",
    recordVideo: { dir: output, size: { width: 1400, height: 940 } },
  });
  const page = await context.newPage(),
    errors = [],
    checks = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.addInitScript(() => {
    window.mermaidCopy = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          if (window.mermaidCopyFails) throw Error("clipboard denied");
          window.mermaidCopy.push(text);
        },
      },
    });
  });
  page.setDefaultTimeout(15_000);
  let passed = false;
  try {
    await page.goto(vite.resolvedUrls.local[0]);
    const diagram = page.getByRole("img", { name: "Mermaid 流程图" }).first();
    await diagram.waitFor();
    const preview = page.getByRole("region", { name: "Markdown 文件预览" });
    const fileDiagram = preview.getByRole("img", { name: "Mermaid 流程图" });
    await fileDiagram.waitFor();
    assert.equal(await fileDiagram.locator(".node").count(), 9);
    checks.push("Markdown file preview renders Mermaid flowcharts with the same diagram component");
    const fileCode = preview.locator("pre:has(code.language-js)");
    assert.equal((await fileCode.textContent()).trim(), "const answer = 42;");
    assert.equal(await fileCode.getAttribute("node"), null);
    checks.push("Markdown files keep ordinary code fences as plain code blocks");
    const status = await diagram.evaluate((element) => ({
      parserErrors: element.querySelectorAll("parsererror").length,
      nodes: element.querySelectorAll(".node").length,
      labels: [...element.querySelectorAll(".node")].map((n) => n.textContent),
      svg: element.innerHTML,
    }));
    await writeFile(join(output, baseline ? "before.svg" : "after.svg"), status.svg);
    await page.screenshot({ path: join(output, baseline ? "before.png" : "flowchart.png") });
    if (baseline) {
      console.log(JSON.stringify({ ...status, svg: undefined }));
      assert(status.parserErrors > 0, "baseline should reproduce the SVG XML error");
      checks.push("baseline reproduces invalid XML rendering");
    } else {
      assert.equal(status.parserErrors, 0);
      assert.equal(status.nodes, 9);
      assert(status.labels.every((label) => label.trim().length));
      checks.push("all nine multiline nodes render without parser errors");
      const geometry = await diagram.evaluate((element) => {
        const nodes = [...element.querySelectorAll(".node")];
        const labelOverflow = nodes
          .filter((node) => {
            const shape = node.querySelector(".label-container").getBoundingClientRect();
            const label = node.querySelector(".label").getBoundingClientRect();
            return (
              label.left < shape.left - 1 ||
              label.right > shape.right + 1 ||
              label.top < shape.top - 1 ||
              label.bottom > shape.bottom + 1
            );
          })
          .map((node) => node.id);
        const wrongEdges = [...element.querySelectorAll("path.flowchart-link")].flatMap((path) => {
          const [, from, to] = path.dataset.id.split("_");
          const errors = [];
          for (const [id, length] of [
            [from, 0],
            [to, path.getTotalLength()],
          ]) {
            const point = path.getPointAtLength(length).matrixTransform(path.getScreenCTM());
            const bounds = nodes
              .find((node) => node.id.includes("-flowchart-" + id + "-"))
              .querySelector(".label-container")
              .getBoundingClientRect();
            const outside = Math.hypot(
              Math.max(bounds.left - point.x, 0, point.x - bounds.right),
              Math.max(bounds.top - point.y, 0, point.y - bounds.bottom),
            );
            if (outside > 8) errors.push({ id, outside });
          }
          return errors;
        });
        return {
          labelOverflow,
          wrongEdges,
          edges: element.querySelectorAll("path.flowchart-link").length,
        };
      });
      assert.deepEqual(geometry.labelOverflow, []);
      assert.deepEqual(geometry.wrongEdges, []);
      assert.equal(geometry.edges, 10);
      checks.push("all labels fit their nodes and all ten edges reach their intended endpoints");
      const figure = page.locator("figure").first();
      const expand = figure.getByRole("button", { name: "全屏查看流程图" });
      const previewDialog = page.getByRole("dialog", { name: "流程图预览" });
      const viewport = previewDialog.getByRole("region", { name: "流程图画布" });
      const previewSvg = previewDialog.locator("svg:has(.node)");
      await expand.click();
      await previewDialog.waitFor();
      const windowSize = page.viewportSize();
      await page.waitForFunction(() => {
        const dialog = document.querySelector(".lumo-mermaid-preview[open]");
        return dialog?.getBoundingClientRect().width === innerWidth;
      });
      assert.deepEqual(await previewDialog.boundingBox(), { x: 0, y: 0, ...windowSize });
      assert.equal(await previewSvg.locator(".node").count(), 9);
      assert.equal(
        await figure.locator("svg:has(.node)").count(),
        1,
        "use one SVG instance per diagram",
      );
      const fit = await previewSvg.boundingBox();
      await previewDialog.getByRole("button", { name: "放大流程图" }).click();
      assert((await previewSvg.boundingBox()).width > fit.width);
      const initialScroll = await viewport.evaluate((node) => node.scrollLeft);
      await page.mouse.move(windowSize.width / 2, windowSize.height / 2);
      await page.mouse.down();
      await page.mouse.move(windowSize.width / 2 - 80, windowSize.height / 2);
      await page.mouse.up();
      assert((await viewport.evaluate((node) => node.scrollLeft)) > initialScroll);
      await previewDialog.getByRole("button", { name: "放大流程图" }).click();
      await previewDialog.getByRole("button", { name: "放大流程图" }).click();
      const headerStyle = (dialog, labels) =>
        Promise.all(
          labels.map((name) =>
            dialog.getByRole("button", { name, exact: true }).evaluate((button) => {
              const style = getComputedStyle(button);
              const header = button.closest("header").getBoundingClientRect();
              return [
                style.width,
                style.height,
                style.lineHeight,
                style.borderRadius,
                style.borderColor,
                style.backgroundColor,
                style.boxShadow,
                header.height,
                button.getBoundingClientRect().top - header.top,
              ];
            }),
          ),
        );
      const header = previewDialog.locator(".image-viewer-header");
      const diagramControls = ["缩小流程图", "适合窗口", "放大流程图", "关闭窗口"];
      await page.mouse.move(10, windowSize.height - 10);
      assert.equal(await header.locator("button").count(), 4);
      assert.equal(await header.locator(".image-viewer-fit").textContent(), "200%");
      const diagramStyles = await headerStyle(previewDialog, diagramControls);
      const toolbar = await header.locator(".image-viewer-actions").boundingBox();
      const toolbarLeft = Math.floor(toolbar.x) - 12;
      await page.screenshot({
        path: join(output, "flowchart-toolbar.png"),
        clip: { x: toolbarLeft, y: 0, width: windowSize.width - toolbarLeft, height: 62 },
      });
      await page.screenshot({ path: join(output, "flowchart-zoomed.png") });
      await previewDialog.getByRole("button", { name: "适合窗口" }).click();
      assert(Math.abs((await previewSvg.boundingBox()).width - fit.width) < 1);
      await page.screenshot({ path: join(output, "flowchart-fullscreen.png") });
      await page.keyboard.press("Escape");
      await previewDialog.waitFor({ state: "hidden" });
      assert.equal(await expand.evaluate((button) => button === document.activeElement), true);
      await diagram.click();
      await previewDialog.waitFor();
      await page.setViewportSize({ width: 390, height: 780 });
      await page.waitForFunction(() => {
        const svg = document.querySelector(".lumo-mermaid-preview-art > svg");
        const bounds = svg?.getBoundingClientRect();
        return bounds && bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth;
      });
      const portrait = await previewSvg.boundingBox();
      assert(portrait.x >= 0 && portrait.x + portrait.width <= 390);
      await previewDialog.getByRole("button", { name: "关闭窗口" }).click();
      await page.setViewportSize(windowSize);
      await page.getByRole("button", { name: "打开图片样例" }).click();
      const imageDialog = page.getByRole("dialog", { name: "图片样例" });
      for (let step = 0; step < 3; step++)
        await imageDialog.getByRole("button", { name: "放大图片" }).click();
      await page.mouse.move(10, windowSize.height - 10);
      assert.equal(await imageDialog.locator(".image-viewer-fit").textContent(), "200%");
      assert.deepEqual(
        diagramStyles,
        await headerStyle(imageDialog, ["缩小图片", "适合窗口", "放大图片", "关闭图片预览"]),
      );
      await imageDialog.getByRole("button", { name: "关闭图片预览" }).click();
      await imageDialog.waitFor({ state: "hidden" });
      checks.push(
        "diagram and image previews use identical zoom and close button styles at 200 percent",
      );
      checks.push(
        "fullscreen opens by button and diagram, scales vector content, pans, fits, and restores focus on close",
      );
      await page.getByRole("button", { name: "弹窗内流程图" }).click();
      const parentDialog = page.getByRole("dialog", { name: "会话预览" });
      await parentDialog.getByRole("button", { name: "全屏查看流程图" }).click();
      await previewDialog.waitFor();
      await page.keyboard.press("Escape");
      await previewDialog.waitFor({ state: "hidden" });
      await parentDialog.waitFor();
      await page.keyboard.press("Escape");
      await parentDialog.waitFor({ state: "hidden" });
      checks.push("Escape closes the full-screen preview before the surrounding dialog");
      const rawSource = await page.evaluate(() => window.mermaidQA.source);
      await figure.getByRole("button", { name: "查看流程图源码", exact: true }).click();
      const code = figure.getByLabel("流程图源码", { exact: true });
      assert.equal(await code.textContent(), rawSource);
      assert.equal(await figure.getByRole("img").count(), 0);
      await figure.getByRole("button", { name: "复制流程图源码", exact: true }).click();
      await figure.getByRole("button", { name: "已复制流程图源码", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.mermaidCopy.at(-1)), rawSource);
      await page.screenshot({ path: join(output, "source-and-copy.png") });
      await figure.getByRole("button", { name: "查看流程图", exact: true }).click();
      await diagram.waitFor();
      checks.push(
        "source toggle preserves original Mermaid text and copy writes exactly that source",
      );
      await page.getByRole("button", { name: "切换主题", exact: true }).click();
      const darkFill = await diagram
        .locator(".node rect")
        .first()
        .evaluate((node) => getComputedStyle(node).fill);
      assert.notEqual(darkFill, "rgb(250, 250, 250)");
      await page.screenshot({ path: join(output, "flowchart-dark.png") });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const toolbar = figure
          .getByRole("button", { name: "复制流程图源码", exact: true })
          .or(figure.getByRole("button", { name: "已复制流程图源码", exact: true }));
        const bounds = await toolbar.boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width);
        assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
      }
      checks.push("theme changes and phone/desktop widths keep diagram and actions readable");
      await page.getByRole("button", { name: "第二张图", exact: true }).click();
      await page
        .getByRole("img", { name: "Mermaid 流程图" })
        .nth(2)
        .locator("svg .actor")
        .first()
        .waitFor();
      const references = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('figure [role="img"] svg [id]')].map((n) => n.id);
        const invalid = [...document.querySelectorAll("figure [marker-end]")].filter((n) => {
          const id = n.getAttribute("marker-end").match(/#([^)]*)\)/)?.[1];
          return id && !n.closest("svg").querySelector('[id="' + id + '"]');
        });
        return { duplicates: ids.length - new Set(ids).size, invalid: invalid.length };
      });
      assert.deepEqual(references, { duplicates: 0, invalid: 0 });
      checks.push("flowchart and sequence diagram coexist with independent arrow markers");
      await page.getByRole("button", { name: "HTML 标签", exact: true }).click();
      await diagram.locator("foreignObject").first().waitFor();
      const xmlError = await diagram.evaluate(
        (el) =>
          new DOMParser()
            .parseFromString(
              new XMLSerializer().serializeToString(el.querySelector("svg")),
              "image/svg+xml",
            )
            .querySelector("parsererror")?.textContent || "",
      );
      assert.equal(xmlError, "");
      assert.equal(await diagram.locator(".node").count(), 9);
      checks.push("explicit HTML labels with br/br-slash remain valid SVG under the nonce path");
      await page.getByRole("button", { name: "更新消息", exact: true }).click();
      await diagram.getByText("更新后的开始", { exact: true }).waitFor();
      await page.evaluate(() => (window.mermaidCopyFails = true));
      await figure.getByRole("button", { name: "复制流程图源码", exact: true }).click();
      await figure
        .getByRole("alert")
        .getByText("复制失败，请切换源码后手动复制。", { exact: true })
        .waitFor();
      await page.getByRole("button", { name: "无效消息", exact: true }).click();
      await figure
        .getByRole("status")
        .getByText("图表暂无法解析，已保留源码。", { exact: true })
        .waitFor();
      assert.equal(await expand.count(), 0);
      assert.equal(
        await figure.getByLabel("流程图源码", { exact: true }).textContent(),
        "flowchart LR; A[未闭合",
      );
      await page.evaluate(() => (window.mermaidCopyFails = false));
      await figure.getByRole("button", { name: "复制流程图源码", exact: true }).click();
      await figure.getByRole("button", { name: "已复制流程图源码", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.mermaidCopy.at(-1)), "flowchart LR; A[未闭合");
      checks.push(
        "message updates, parse failures, clipboard failures and retry preserve the source",
      );
      await page.getByRole("button", { name: "HTML 标签", exact: true }).click();
      await diagram.locator(".node").nth(8).waitFor();
      await page.getByRole("button", { name: "切换主题", exact: true }).click();
    }
    assert.deepEqual(errors, []);
    passed = true;
  } catch (error) {
    await page.screenshot({ path: join(output, "failure.png") });
    throw error;
  } finally {
    await writeFile(
      join(output, baseline ? "baseline.json" : "verification.json"),
      JSON.stringify({ passed, baseline, checks, errors }, null, 2),
    );
    await context.close();
    await page.video()?.saveAs(join(output, baseline ? "before.webm" : "mermaid-demo.webm"));
    await browser.close();
    await vite.close();
  }
}
