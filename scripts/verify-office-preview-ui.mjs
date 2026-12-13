import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/canvas-label-archive-search-2026-11-13/office-preview-ui");
const { default: ExcelJS } = await import("exceljs");
const multi = new ExcelJS.Workbook();
multi.addWorksheet("第一页").addRow(["首页内容"]);
multi.addWorksheet("第二页").addRow(["第二页内容"]);
await multi.xlsx.writeFile("work/deploy/office-samples/multi.xlsx");
const source = `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{ArtifactPreview}from'./components/ArtifactPreview';import'./styles.less';import'./theme.less';
const read=path=>()=>fetch('/samples/'+path).then(r=>r.arrayBuffer()).then(b=>({data:btoa(String.fromCharCode(...new Uint8Array(b)))}));
function Root(){const[xlsx,setXlsx]=useState('sample.xlsx');window.__officeSheet=setXlsx;return <main style={{height:'100vh',display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:16,padding:16,background:'var(--soft)'}}>{['sample.docx','sample.pptx',xlsx].map(path=><section data-format={path.split('.').pop()} key={path} style={{display:'flex',flexDirection:'column',minWidth:0,minHeight:0,background:'var(--surface)',border:'1px solid var(--border)',borderRadius:12,overflow:'hidden'}}><h2 style={{padding:'12px 16px',margin:0,fontSize:14,borderBottom:'1px solid var(--border)'}}>{path}</h2><div style={{flex:1,minHeight:0,overflow:'auto'}}><ArtifactPreview cwd="" path={path} content="" readAsset={read(path)}/></div></section>)}</main>};createRoot(document.getElementById('root')).render(<Root/>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "office-preview-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const samples = pathname.startsWith("/samples/");
    const root = samples ? resolve("work/deploy/office-samples") : output;
    const file = join(
      root,
      samples ? pathname.slice(9) : pathname === "/" ? "index.html" : pathname,
    );
    if (!file.startsWith(root + "/")) throw Error("bad path");
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" }),
  page = await browser.newPage({ viewport: { width: 1500, height: 960 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error("PAGEERROR", e.stack);
});
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page
    .locator("[data-format=docx]")
    .getByText("中文内容 & <数据>", { exact: true })
    .waitFor();
  await page.locator("[data-format=pptx]").getByText("需求分析", { exact: true }).waitFor();
  await page.locator("[data-format=xlsx] td").filter({ hasText: "1200" }).first().waitFor();
  assert.equal(await page.locator("[role=alert]").count(), 0);
  assert.equal(
    await page.locator("[data-format=xlsx] td").filter({ hasText: "1200" }).count(),
    2,
    "numeric and cached formula results must render",
  );
  assert.equal(
    await page.locator("[data-format=pptx]").getByText("要点二", { exact: true }).count(),
    1,
  );
  assert.equal(await page.getByRole("combobox", { name: "工作表", exact: true }).count(), 0);
  assert.equal(await page.locator(".spreadsheet-sheet-name").innerText(), "预算");
  await page.evaluate(() => window.__officeSheet("multi.xlsx"));
  const sheets = page.getByRole("combobox", { name: "工作表", exact: true });
  await sheets.waitFor();
  await sheets.click();
  await page.getByRole("option", { name: "第二页", exact: true }).click();
  await page.getByText("第二页内容", { exact: true }).waitFor();
  await mkdir("work/deploy/screenshots", { recursive: true });
  await page.screenshot({ path: "work/deploy/screenshots/office-preview-three-formats.png" });
  await page.setViewportSize({ width: 1050, height: 700 });
  assert.equal(await page.locator("[role=alert]").count(), 0);
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    realOOXML: true,
    docxText: true,
    pptxSlides: true,
    xlsxSheets: true,
    singleSheetWithoutSelector: true,
    multipleSheetsSwitch: true,
    formulaCache: true,
    errors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/canvas-label-archive-search-2026-11-13/office-preview-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
  if (process.env.LUMO_QA_VISUAL === "1") {
    console.log("VISUAL_URL", `http://127.0.0.1:${server.address().port}`);
    await new Promise((done) => setTimeout(done, 55000));
  }
} finally {
  await browser.close();
  server.close();
}
