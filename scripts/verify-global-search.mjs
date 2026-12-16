import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import { PNG } from "pngjs";

// Exercise production components and navigation in the browser preview. No model
// or native view is simulated; this does not prove macOS compositing/cursor rects.
const output = await mkdtemp(join(tmpdir(), "lumo-global-search-"));
const artifacts = resolve(process.env.LUMO_QA_ARTIFACTS || "work/qa/20261212-global-search");
await mkdir(artifacts, { recursive: true });
const source = `
import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';
import{Search}from'lucide-react';import{Button,Input}from'@lumo/ui';
import{GlobalSearch}from'./components/GlobalSearch';import{SettingsPage}from'./components/Management';
import{SchedulesPage}from'./components/Schedules';import{ResizeHandle}from'./components/ResizeHandle';import{Modal}from'./components/Modal';
import{ImagePreviewDialog}from'./components/ImagePreviewDialog';
import{StartupScreen}from'./components/StartupScreen';
import{useHub}from'./lib/store';import{useToolDock}from'./lib/tool-dock';import{openSearchTarget}from'./lib/search-navigation';import{listenForSearchShortcut}from'./lib/search-shortcut';import{createNavigationSelector}from'./lib/navigation-sessions';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const session={id:'chat-1',name:'刷新与排序',created:1,workspaceId:'project',agentId:'codex',roleIds:[],nativeIds:{},mode:'single',status:'completed',messages:[{id:'message',role:'assistant',name:'Agent',time:1,blocks:[{id:'text',type:'text',text:'正文中的独特关键词 LUMO_CONTENT_MATCH'}]}]};
useHub.setState({ready:true,page:'workbench',activeSession:'chat-1',activeWorkspace:'project',scan:async()=>{},workspaces:[{id:'project',name:'验收项目',path:'/qa'}],sessions:[session],resources:[{id:'skill-1',name:'界面设计',kind:'skill',path:'/qa/skills/design.md',content:'设计检查正文',enabled:true}],plugins:[{id:'qa.canvas',path:'/qa',enabled:true,manifest:{id:'qa.canvas',name:'验收画布',description:'图形设计与标注',version:'1',apiVersion:1,permissions:[],panel:'panel.html',contributes:{tool:{id:'canvas',label:'验收画布'}}},panelHtml:'',script:''},{id:'qa.disabled',path:'/qa',enabled:false,manifest:{id:'qa.disabled',name:'停用插件',description:'测试停用入口',version:'1',apiVersion:1,permissions:[]},panelHtml:'',script:''}],schedules:[{id:'task-1',name:'每日检查',prompt:'检查本地结果',agentId:'codex',profileId:'',workspaceId:'project',permissionMode:'auto',frequency:'daily',time:'09:00',intervalMinutes:60,nextRun:0,enabled:false,runs:[]}]});
const navigation=createNavigationSelector();window.__qa={hub:useHub,dock:useToolDock};
const smallImage='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#bddacf"/></svg>');
const thumbnail='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="120"><rect width="40" height="120" fill="#bddacf"/></svg>');
const original='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="2400"><rect width="800" height="2400" fill="#bddacf"/></svg>');
window.__qa.smallImage=smallImage;
function DelayedImage(){const[ready,setReady]=useState(false);useEffect(()=>{const timer=setTimeout(()=>setReady(true),350);return()=>clearTimeout(timer)},[]);return <><img src={ready?original:thumbnail} data-thumbnail={!ready||undefined} alt='延迟原图'/>{!ready&&<p role='status'>正在加载图片…</p>}</>}
function Demo(){const[search,setSearch]=useState(0),[resizer,setResizer]=useState(true),[width,setWidth]=useState(260),[floating,setFloating]=useState(false);const page=useHub(s=>s.page),sessions=useHub(navigation);
useEffect(()=>listenForSearchShortcut(window,()=>setSearch(value=>value+1)),[]);return <>
<div className='sidebar-top' style={{width:260}}><span className='wordmark' data-tauri-drag-region>Lumo</span><Button className='icon-button global-search-trigger' aria-label='全局搜索' onClick={()=>setSearch(value=>value+1)}><Search size={16}/></Button></div>
<div style={{padding:24}}><Input aria-label='普通输入框'/><div contentEditable suppressContentEditableWarning aria-label='富文本输入框' style={{minHeight:30,border:'1px solid gray',marginTop:12}}/>
<div style={{height:60,display:'flex'}}>{resizer&&<ResizeHandle label='验收分隔条' value={width} min={200} max={400} onChange={setWidth}/>}</div>
<Button onClick={()=>setResizer(v=>!v)}>切换分隔条</Button><Button onClick={()=>setFloating(true)}>打开拖拽弹窗</Button></div>
<ImagePreviewDialog name='缩放验收.png' trigger={<Button>打开图片预览</Button>}><img alt='缩放测试图片' src={'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#bddacf"/><circle cx="720" cy="360" r="60" fill="#48545b"/></svg>')}/></ImagePreviewDialog>
<ImagePreviewDialog name='延迟原图.png' trigger={<Button>打开延迟原图</Button>}><DelayedImage/></ImagePreviewDialog>
<ImagePreviewDialog name='缓存小图.png' trigger={<Button>打开缓存小图</Button>}><img alt='缓存小图' src={smallImage}/></ImagePreviewDialog>
{page==='settings'&&<SettingsPage/>}{page==='schedules'&&<SchedulesPage/>}
{!!search&&<GlobalSearch request={search} sessions={sessions} onClose={()=>setSearch(0)} onSelect={target=>{openSearchTarget(target);setSearch(0)}}/>}
{floating&&<Modal title='拖拽验收' onClose={()=>setFloating(false)}><Input aria-label='弹窗输入框'/></Modal>}
</>};createRoot(document.getElementById('root')).render(new URL(location.href).searchParams.has('startup')?<StartupScreen error='' onRetry={()=>{}}/>:<Demo/>);
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "error",
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "global-search-preview-test",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    const file = resolve(output, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(output + "/")) throw Error("Invalid path");
    response.setHeader(
      "content-type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "application/octet-stream",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(10000);
const errors = [],
  checks = [],
  colors = {};
page.on("pageerror", (error) => errors.push(error.message));
const search = page.getByRole("combobox", { name: "搜索客户端" });
const open = async (query) => {
  await page.keyboard.press("Control+k");
  await search.waitFor();
  await search.fill(query);
  await page.waitForFunction(
    () => document.querySelector("#global-search-results")?.getAttribute("aria-busy") === "false",
  );
};
const option = (name) => page.getByRole("option").filter({ hasText: name });
const searchLayout = [];
const measureSearch = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [".global-search-modal", ".global-search-field", ".global-search-footer"].map((selector) => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [selector, { x, y, width, height }];
      }),
    ),
  );
const checkSearchLayout = async () => {
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 1024, height: 600 },
    { width: 640, height: 360 },
    { width: 375, height: 667 },
  ]) {
    await page.setViewportSize(viewport);
    await open("");
    await page.waitForFunction(
      () => !document.getAnimations().some((animation) => animation.playState === "running"),
    );
    const baseline = await measureSearch();
    await page.evaluate(() => {
      const frames = [];
      let frame;
      const sample = () => {
        frames.push(
          [".global-search-modal", ".global-search-field", ".global-search-footer"].flatMap(
            (selector) => {
              const { x, y, width, height } = document
                .querySelector(selector)
                .getBoundingClientRect();
              return [x, y, width, height];
            },
          ),
        );
        frame = requestAnimationFrame(sample);
      };
      window.__searchLayout = () => {
        cancelAnimationFrame(frame);
        return frames;
      };
      sample();
    });
    const stable = async (state) => {
      const bounds = await measureSearch();
      for (const [selector, rect] of Object.entries(bounds)) {
        for (const [dimension, value] of Object.entries(rect))
          assert(
            Math.abs(value - baseline[selector][dimension]) < 1,
            `${viewport.width}×${viewport.height} ${state}: ${selector} ${dimension} moved`,
          );
        assert(rect.y >= 0 && rect.y + rect.height <= viewport.height + 1);
        assert(rect.x >= 0 && rect.x + rect.width <= viewport.width + 1);
      }
      searchLayout.push({ viewport, state, bounds });
    };
    for (const query of ["LUMO_CONTENT_MATCH", "NO_SUCH_SEARCH_RESULT", "设计", ""]) {
      await search.fill(query);
      await stable(`input: ${query}`);
      await page.waitForFunction(
        () =>
          document.querySelector("#global-search-results")?.getAttribute("aria-busy") === "false",
      );
      await stable(`resolved: ${query}`);
    }
    // Keep the input and footer anchored while results overflow, then switch
    // from the long feature list to shorter categories.
    await page.getByRole("tab", { name: /^功能/ }).click();
    const panel = page.locator("#global-search-panel");
    assert(
      await panel.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop > 0;
      }),
      "Long search results scroll inside their panel",
    );
    await stable("scroll long results");
    for (const category of [/^资源/, /^会话/, /^全部/]) {
      await page.getByRole("tab", { name: category }).click();
      await stable(`category: ${category.source}`);
    }
    await search.pressSequentially("NO_SUCH_SEARCH_RESULT", { delay: 8 });
    await page.getByRole("status").filter({ hasText: "没有匹配的结果" }).waitFor();
    await stable("empty results");
    await page.screenshot({
      path: join(artifacts, `search-layout-empty-${viewport.width}x${viewport.height}.png`),
    });
    const frames = await page.evaluate(() => window.__searchLayout());
    for (const frame of frames)
      assert(
        frame.every((value, index) => Math.abs(value - frames[0][index]) < 1),
        "Search bounds must stay stable on every animation frame, including rapid typing",
      );
    searchLayout.push({ viewport, sampledFrames: frames.length });
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "detached" });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  checks.push(
    "Search dialog, input and footer keep their bounds through asynchronous results, empty states, category changes and internal scrolling at four viewport sizes.",
  );
};
try {
  await page.goto("http://127.0.0.1:" + server.address().port + "/?startup");
  await page.waitForFunction(() => document.querySelector(".startup-mark")?.naturalWidth > 0);
  assert.equal(await page.locator(".startup-mark").getAttribute("src"), "/mascot/lumo.png");
  const initialHTML = await readFile(join(output, "index.html"), "utf8");
  assert.equal(
    await page.evaluate(
      (html) =>
        new DOMParser()
          .parseFromString(html, "text/html")
          .querySelector(".startup-mark")
          ?.getAttribute("src"),
      initialHTML,
    ),
    "/mascot/lumo.png",
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.screenshot({ path: join(artifacts, "startup-" + theme + ".png") });
  }
  checks.push(
    "Static initial HTML and the React startup screen use the same loaded Lumo mascot; light and dark layouts captured.",
  );
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("button", { name: "全局搜索", exact: true }).waitFor();
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await search.waitFor();
  assert(await search.evaluate((element) => element === document.activeElement));
  assert.equal(await page.getByRole("tab").count(), 6);
  assert.equal(
    await page
      .locator(".global-search-modal")
      .evaluate((element) => getComputedStyle(element).animationName),
    "search-enter",
  );
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  const field = page.getByRole("textbox", { name: "普通输入框", exact: true });
  await field.focus();
  await page.keyboard.press("Shift+a");
  await page.keyboard.press("Shift");
  assert.equal(await search.count(), 0);
  await page.keyboard.press("Shift");
  await search.waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "普通输入框",
  );
  checks.push(
    "Double Shift opens and focuses search from an input; typing with Shift is not mistaken for a clean tap.",
  );

  await open("LUMO_CONTENT_MATCH");
  await option("刷新与排序").waitFor();
  await page.keyboard.press("Enter");
  await search.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "chat-1");
  checks.push("Existing asynchronous conversation-body search remains selectable by keyboard.");

  await open("skill配置");
  await option("Skills").waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Skills", exact: true }).waitFor();
  await open("界面设计");
  await page.getByRole("tab", { name: /资源/ }).click();
  await option("界面设计").click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Skill名称", exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("dialog")
      .getByRole("textbox", { name: "Skill名称", exact: true })
      .inputValue(),
    "界面设计",
  );
  await page.getByRole("dialog").getByRole("button", { name: "关闭弹窗" }).click();
  checks.push(
    "Skill configuration and the selected Skill editor open through real settings navigation.",
  );

  await open("验收画布");
  await option("验收画布").click();
  await search.waitFor({ state: "detached" });
  assert.deepEqual(
    await page.evaluate(() =>
      window.__qa.dock.getState().tabs.map((tab) => [tab.kind, tab.pluginId]),
    ),
    [["plugin", "qa.canvas"]],
  );
  await open("验收画布");
  await option("验收画布").click();
  await search.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.__qa.dock.getState().tabs.length), 1);
  await open("停用插件");
  await option("停用插件").click();
  assert.equal(
    await page.getByRole("searchbox", { name: "搜索已安装插件" }).inputValue(),
    "qa.disabled",
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.__qa.hub.getState().plugins.find((plugin) => plugin.id === "qa.disabled").enabled,
    ),
    false,
  );
  await open("插件配置");
  await page
    .getByRole("option")
    .filter({ has: page.getByText("插件", { exact: true }) })
    .click();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="搜索已安装插件"]').value === "",
  );
  assert.equal(await page.getByRole("searchbox", { name: "搜索已安装插件" }).inputValue(), "");
  checks.push(
    "Tool plugins open the active dock once; disabled plugins route to configuration without enabling them.",
  );

  await open("每日检查");
  await page.getByRole("tab", { name: /定时任务/ }).click();
  await option("每日检查").click();
  await page.getByRole("dialog").waitFor();
  assert.equal(
    await page.getByRole("dialog").getByRole("textbox", { name: "任务名称" }).inputValue(),
    "每日检查",
  );
  await page.getByRole("dialog").getByRole("button", { name: "关闭弹窗" }).click();
  checks.push(
    "A scheduled-task result opens the exact task editor without executing or enabling it.",
  );

  await page.evaluate(() => window.__qa.hub.setState({ page: "workbench" }));
  const trigger = page.getByRole("button", { name: "全局搜索", exact: true });
  assert.equal(
    await trigger.evaluate((element) => element.closest("[data-tauri-drag-region]")),
    null,
  );
  for (const locator of [trigger, field, page.locator('[contenteditable="true"]').first()]) {
    await locator.hover();
    const expected = locator === trigger ? "pointer" : "text";
    for (let index = 0; index < 10; index++)
      assert.equal(await locator.evaluate((element) => getComputedStyle(element).cursor), expected);
  }
  assert.equal(
    await trigger.locator("svg").evaluate((element) => getComputedStyle(element).pointerEvents),
    "none",
  );
  const separator = page.getByRole("separator", { name: "验收分隔条" });
  const startDrag = async () => {
    const box = await separator.boundingBox();
    await page.mouse.move(box.x + 2, box.y + 8);
    await page.mouse.down();
    assert(await page.evaluate(() => document.body.classList.contains("resizing")));
  };
  await startDrag();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.equal(await page.evaluate(() => document.body.classList.contains("resizing")), false);
  await page.mouse.up();
  await startDrag();
  await separator.dispatchEvent("lostpointercapture");
  assert.equal(await page.evaluate(() => document.body.classList.contains("resizing")), false);
  await page.mouse.up();
  await startDrag();
  await page.evaluate(() =>
    document.querySelectorAll("button").forEach((button) => {
      if (button.textContent === "切换分隔条") button.click();
    }),
  );
  assert.equal(await page.evaluate(() => document.body.classList.contains("resizing")), false);
  await page.mouse.up();
  checks.push(
    "Pointer/text cursors and icon hit areas stay stable; resize cleanup works on blur, lost capture and unmount.",
  );

  await page.getByRole("button", { name: "打开拖拽弹窗" }).click();
  const header = page.locator(".modal-header");
  const box = await header.boundingBox();
  await page.mouse.move(box.x + 120, box.y + 15);
  await page.mouse.down();
  assert(
    await page.evaluate(() => document.documentElement.classList.contains("is-dragging-float")),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  assert.equal(
    await page.evaluate(() => document.documentElement.classList.contains("is-dragging-float")),
    false,
  );
  await page.keyboard.press("Escape");
  checks.push("Floating-dialog drag releases its global cursor on focus loss.");

  const imageOpening = [];
  await page.evaluate(async () => {
    const image = new Image();
    image.src = window.__qa.smallImage;
    await image.decode();
  });
  for (const label of ["打开延迟原图", "打开缓存小图", "打开缓存小图"]) {
    await page.evaluate(() => {
      window.__imageOpeningFrames = [];
      window.__stopImageOpeningFrames = false;
      const sample = () => {
        const view = document.querySelector(".image-viewer-viewport");
        for (const image of document.querySelectorAll(".image-viewer-frame > img")) {
          const rect = image.getBoundingClientRect(),
            style = getComputedStyle(image);
          if (
            image.naturalWidth &&
            rect.width &&
            rect.height &&
            style.visibility === "visible" &&
            style.display !== "none"
          )
            window.__imageOpeningFrames.push({
              time: performance.now(),
              thumbnail: image.hasAttribute("data-thumbnail"),
              width: rect.width,
              height: rect.height,
              expectedWidth:
                image.naturalWidth *
                Math.min(
                  view.clientWidth / image.naturalWidth,
                  view.clientHeight / image.naturalHeight,
                ),
              expectedHeight:
                image.naturalHeight *
                Math.min(
                  view.clientWidth / image.naturalWidth,
                  view.clientHeight / image.naturalHeight,
                ),
            });
        }
        if (!window.__stopImageOpeningFrames) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector(".image-viewer-frame > img:not([data-thumbnail])")?.naturalWidth > 0,
    );
    await page.waitForTimeout(180);
    const frames = await page.evaluate(() => {
      window.__stopImageOpeningFrames = true;
      return window.__imageOpeningFrames;
    });
    const thumbnailFrames = frames.filter((frame) => frame.thumbnail);
    const wrongSizeFrames = frames.filter(
      (frame) =>
        !frame.thumbnail &&
        (Math.abs(frame.width - frame.expectedWidth) > 1 ||
          Math.abs(frame.height - frame.expectedHeight) > 1),
    );
    imageOpening.push({
      label,
      visibleFrames: frames.length,
      thumbnailFrames: thumbnailFrames.length,
      wrongSizeFrames,
      frames,
    });
    await writeFile(
      join(artifacts, "image-open-frames.json"),
      JSON.stringify(imageOpening, null, 2),
    );
    assert(
      frames.length > 2 && thumbnailFrames.length === 0 && wrongSizeFrames.length === 0,
      "Image opening showed a thumbnail or an unfitted frame: " +
        JSON.stringify(imageOpening.at(-1)),
    );
    await page.getByRole("button", { name: "关闭图片预览", exact: true }).click();
  }
  checks.push(
    "Delayed originals and repeated cached small-image opens paint only at the fitted size; every animation frame is checked for visible thumbnails and size jumps.",
  );

  await page.getByRole("button", { name: "打开图片预览", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(".image-viewer-frame")?.clientWidth > 100 &&
      !!document.querySelector(".image-viewer-frame")?.style.width,
  );
  const before = await page.locator(".image-viewer-frame").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { width: box.width, x: box.left + box.width * 0.6, y: box.top + box.height * 0.45 };
  });
  await page.locator(".image-viewer-viewport").evaluate(
    (element, point) =>
      element.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          deltaY: -Math.log(2) * 100,
          clientX: point.x,
          clientY: point.y,
          bubbles: true,
          cancelable: true,
        }),
      ),
    before,
  );
  await page.waitForFunction(
    (width) =>
      Math.abs(
        document.querySelector(".image-viewer-frame").getBoundingClientRect().width - width * 2,
      ) < 2,
    before.width,
  );
  const anchored = await page.locator(".image-viewer-frame").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { x: box.left + box.width * 0.6, y: box.top + box.height * 0.45 };
  });
  assert(
    Math.abs(anchored.x - before.x) < 2 && Math.abs(anchored.y - before.y) < 2,
    "Pinch moved the image point under the cursor: " + JSON.stringify({ before, anchored }),
  );
  await page.locator(".image-viewer-viewport").evaluate((element) => {
    for (const [name, scale] of [
      ["gesturestart", 1],
      ["gesturechange", 1.5],
      ["gestureend", 1.5],
    ]) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX: 720, clientY: 500 });
      element.dispatchEvent(event);
    }
  });
  await page.waitForFunction(
    (width) =>
      Math.abs(
        document.querySelector(".image-viewer-frame").getBoundingClientRect().width - width * 3,
      ) < 2,
    before.width,
  );
  await page.getByRole("button", { name: "适合窗口", exact: true }).click();
  await page.waitForFunction(
    (width) =>
      Math.abs(
        document.querySelector(".image-viewer-frame").getBoundingClientRect().width - width,
      ) < 2,
    before.width,
  );
  const sizeBeforeScroll = await page
    .locator(".image-viewer-frame")
    .evaluate((element) => element.clientWidth);
  await page
    .locator(".image-viewer-viewport")
    .dispatchEvent("wheel", { deltaY: 80, ctrlKey: false });
  assert.equal(
    await page.locator(".image-viewer-frame").evaluate((element) => element.clientWidth),
    sizeBeforeScroll,
  );
  await page.getByRole("button", { name: "添加评论", exact: true }).click();
  await page.locator(".image-viewer-frame").click({ position: { x: 200, y: 180 } });
  const comment = page.getByRole("textbox", { name: "图片评论", exact: true });
  await comment.fill("第一条评论");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await comment.waitFor({ state: "detached" });
  assert.equal(await page.locator(".image-viewer-comment-count").textContent(), "1 条评论");
  assert.equal(await page.locator(".image-viewer-options").count(), 0);
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "第一条评论");
  await comment.fill("取消的修改");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "第一条评论");
  await comment.fill("已修改的评论");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  assert.equal(await page.locator(".image-viewer-pin[data-comment-number]").count(), 1);
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "已修改的评论");
  await page.getByRole("button", { name: "删除评论", exact: true }).click();
  assert.equal(await page.locator(".image-viewer-pin[data-comment-number]").count(), 0);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "已修改的评论");
  await page.keyboard.press("Escape");
  await comment.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "第一条评论");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.locator(".image-viewer-frame").click({ position: { x: 700, y: 350 } });
  await comment.fill("第二条评论");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  assert.equal(await page.locator(".image-viewer-comment-count").textContent(), "2 条评论");
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  assert.equal(await comment.inputValue(), "第一条评论");
  await page.getByRole("button", { name: "编辑评论 2", exact: true }).click();
  assert.equal(await comment.inputValue(), "第二条评论");
  await page.getByRole("button", { name: "删除评论", exact: true }).click();
  assert.equal(await page.locator(".image-viewer-comment-count").textContent(), "1 条评论");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 PNG 副本", exact: true }).click();
  const download = await downloadPromise,
    exportedPath = join(artifacts, "image-comments-export.png");
  await download.saveAs(exportedPath);
  const exported = PNG.sync.read(await readFile(exportedPath));
  assert.equal(exported.width, 1200);
  assert.equal(exported.height, 800);
  const blue = [];
  for (let index = 0; index < exported.data.length; index += 4) {
    if (
      exported.data[index] === 36 &&
      exported.data[index + 1] === 97 &&
      exported.data[index + 2] === 201
    )
      blue.push({ x: (index / 4) % exported.width, y: Math.floor(index / 4 / exported.width) });
  }
  assert(
    blue.length > 100 &&
      Math.max(...blue.map((point) => point.x)) - Math.min(...blue.map((point) => point.x)) < 60 &&
      Math.max(...blue.map((point) => point.y)) - Math.min(...blue.map((point) => point.y)) < 60,
    "Export must contain only the remaining comment pin",
  );
  for (let step = 0; step < 3; step++)
    await page.getByRole("button", { name: "缩小图片", exact: true }).click();
  await page.getByRole("button", { name: "编辑评论 1", exact: true }).click();
  const popover = await page.locator(".image-comment-popover").boundingBox();
  assert(
    popover.x >= 0 &&
      popover.y >= 0 &&
      popover.x + popover.width <= 1440 &&
      popover.y + popover.height <= 1000,
    "Comment popover clipped at small zoom",
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await page.waitForFunction(
      () => !document.getAnimations().some((animation) => animation.playState === "running"),
    );
    await page.screenshot({ path: join(artifacts, "image-comment-" + theme + ".png") });
  }
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  checks.push(
    "Image comments show a count and clickable pins; save/cancel/delete/undo and switching between pins work; PNG export contains only the remaining pin, and the editor stays inside the window at 25% zoom in light/dark themes.",
  );
  await page.getByRole("button", { name: "关闭图片预览", exact: true }).click();
  checks.push(
    "Image zoom handles trackpad wheel and WebKit gesture events, preserves the cursor anchor, resets to fit and leaves normal scrolling unchanged; physical gestures require native hardware acceptance.",
  );

  await open("插件");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await search.waitFor();
  await page.waitForTimeout(220);
  assert.equal(await search.count(), 1);
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open("插件");
  assert.equal(
    await page
      .locator(".global-search-modal")
      .evaluate((element) => getComputedStyle(element).animationName),
    "none",
  );
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  checks.push(
    "Search enters and exits with native CSS presence, reopens during exit, and closes immediately with reduced motion.",
  );
  // A normal browser preview cannot refresh native schedule receipts; dismiss
  // its explicit desktop-only notice before capturing the search interface.
  for (const button of await page.locator(".lumo-message-close").all()) await button.click();
  await checkSearchLayout();
  await open("设计");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await page.waitForFunction(
      () => !document.getAnimations().some((animation) => animation.playState === "running"),
    );
    colors[theme] = await page.evaluate(() =>
      Object.fromEntries(
        [".global-search-modal", ".global-search-result", ".global-search-field input"].map(
          (selector) => {
            const style = getComputedStyle(document.querySelector(selector));
            return [selector, { color: style.color, background: style.backgroundColor }];
          },
        ),
      ),
    );
    await page.screenshot({ path: join(artifacts, "global-search-" + theme + ".png") });
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks,
        errors,
        colors,
        searchLayout,
        limitation:
          "Browser preview uses real production UI/store/navigation; it cannot verify macOS native WKWebView cursor/compositing or native app shortcuts.",
      },
      null,
      2,
    ),
  );
  console.log("PASS", JSON.stringify(checks));
} catch (error) {
  await page.screenshot({ path: join(artifacts, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
