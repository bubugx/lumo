import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";

// Real Markdown, message actions, plugin transport and browser layout code;
// only operating-system IPC and its event stream are controlled here.
const output = await mkdtemp(join(tmpdir(), "lumo-message-copy-"));
const artifacts = resolve("work/deploy/message-copy");
await mkdir(artifacts, { recursive: true });
const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {MessageNotice} from '@lumo/ui';
import {MessageView} from './components/Message';
import {PluginHost} from './components/PluginHost';
import {Browser} from './components/Browser';
import {useHub} from './lib/store';
import {qa} from './lib/bridge';
import './styles.less';import './theme.less';import '@lumo/ui/style.less';
const text='第一段结果。\\n\\n\\x60\\x60\\x60ts\\nconst label = "复制代码";\\n\\x60\\x60\\x60\\n\\n\\x60\\x60\\x60\\nfirst\\nsecond\\n\\x60\\x60\\x60\\n\\n    indented code\\n';
const messages=['completed','error','cancelled',undefined].map((status,i)=>({id:'reply-'+i,role:'assistant',name:'Agent',time:1,status,blocks:[{id:'text-'+i,type:'text',text:i===0?text:'结果 '+i+'\\n<lumo-title>隐藏元数据</lumo-title>\\nAuto routed to private-model'},{id:'tail-'+i,type:'text',text:'最后一段结果。'}],...(i===0?{workflowArtifact:{id:'generated-workflow',name:'需求执行工作流',updated:true}}:{})}));
const plugin={id:'copy-qa-plugin',enabled:true,manifest:{id:'copy-qa-plugin',name:'工具内容',version:'1.0.0',permissions:[],contributes:{}},panelHtml:'<h1>工具内容</h1>',script:''};
useHub.setState({ready:true,sessions:[{id:'copy-session',name:'复制回归',mode:'single',workspaceId:'',created:1,status:'completed',nativeIds:{},messages}],plugins:[plugin],activeSession:'copy-session'});
window.__qa={hub:useHub,fixture:qa,text};
function Demo(){const sessions=useHub(s=>s.sessions),notice=useHub(s=>s.notice);return <><main style={{width:760,padding:28}}>{sessions[0].messages.map(m=><MessageView key={m.id} message={m} sessionId="copy-session"/>)}</main><aside className="qa-plugin" style={{position:'fixed',top:24,right:0,width:'55vw',height:150,background:'var(--surface)',border:'1px solid var(--border)'}}><PluginHost plugin={plugin}/></aside><div className="qa-browser tool-pane" style={{position:'fixed',right:0,bottom:0,width:440,height:210}}><Browser visible tab={{id:'browser-qa',type:'browser',url:'https://example.com',revision:1}}/></div><MessageNotice content={notice} onClose={()=>useHub.getState().notify('')}/></>;}
createRoot(document.getElementById('root')).render(<Demo/>);
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "warn",
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "message-copy-fixture",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "\0qa-bridge") return id;
        if (id === "@tauri-apps/api/event") return "\0qa-events";
        if (/(?:^|\/)bridge$/.test(id) && importer?.includes("/apps/desktop/src/"))
          return "\0qa-bridge";
      },
      load(id) {
        if (id === "\0qa-events")
          return `import {qa} from '\0qa-bridge';export async function listen(name,handler){qa.events[name]=handler;return()=>{delete qa.events[name];};}export async function emit(name,payload){qa.events[name]?.({payload});}`;
        if (id !== "\0qa-bridge") return;
        return `
export const desktop=true,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e),formatTime=()=>"12:00";
export const chooseDirectory=async()=>null,chooseFile=async()=>null;
export const qa={events:{},calls:[],pluginVisible:false,browserVisible:false};
export async function call(command,args={}){
 qa.calls.push({command,...args});
 if(command==='plugin_surface_open'){qa.events['plugin-surface-'+args.instance]?.({payload:{event:'runtime.status',phase:'ready'}});return;}
 if(command==='plugin_surface_layout'){qa.pluginVisible=args.visible;return;}
 if(command==='browser_layout'){qa.browserVisible=args.visible;return;}
 if(command==='plugin_surface_snapshot')return 'data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="160"><rect width="800" height="160" fill="#eee"/><text x="30" y="70">Tool snapshot</text></svg>');
 if(command==='artifact_inventory')return [];
 return null;
}`;
      },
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
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [],
  checks = [];
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(12000);
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.__copied = value;
    };
  });
  const first = page.locator("#message-reply-0");
  const copies = first.getByRole("button", { name: "复制代码", exact: true });
  await copies.first().waitFor();
  assert.equal(await copies.count(), 3);
  for (const [index, expected] of [
    'const label = "复制代码";\n',
    "first\nsecond\n",
    "indented code\n",
  ].entries()) {
    const button = copies.nth(index);
    await button.scrollIntoViewIfNeeded();
    assert(await button.isVisible());
    await button.click();
    assert.equal(await page.evaluate(() => window.__copied), expected);
    assert.equal(await button.innerText(), "");
    assert.equal(await button.getAttribute("title"), "已复制");
  }
  checks.push(
    "Fenced, unlabelled and indented code exposes visible buttons that copy exact code, including line breaks and button-label-like text.",
  );
  await first.getByRole("button", { name: "复制回复", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.__copied),
    await page.evaluate(() => window.__qa.text + "\n最后一段结果。"),
  );
  for (const index of [1, 2, 3]) {
    await page
      .locator("#message-reply-" + index)
      .getByRole("button", { name: "复制回复", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.__copied), "结果 " + index + "\n最后一段结果。");
  }
  checks.push(
    "Completed, failed, stopped and legacy assistant messages copy every visible text block without host control tags or routing metadata.",
  );
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    hub.update({
      sessions: hub.sessions.map((session) => ({
        ...session,
        messages: [
          ...session.messages,
          {
            id: "trace-code",
            role: "assistant",
            name: "Agent",
            time: 1,
            status: "completed",
            blocks: [
              {
                id: "tool",
                type: "tool",
                text: JSON.stringify({
                  type: "commandExecution",
                  command: "printf hello",
                  aggregatedOutput: "hello\nworld",
                  status: "completed",
                }),
              },
            ],
          },
        ],
      })),
    });
  });
  const trace = page.locator("#message-trace-code");
  await trace.locator(".process-toggle").click();
  await trace.locator("details > summary").click();
  const traceCopies = trace.getByRole("button", { name: "复制代码", exact: true });
  await traceCopies.first().waitFor();
  assert.equal(await traceCopies.count(), 2);
  await traceCopies.nth(1).click();
  assert.equal(await page.evaluate(() => window.__copied), "hello\nworld");
  checks.push("Expanded execution commands and tool output use the same copy action.");
  const card = first.getByRole("button", { name: /需求执行工作流.*已更新工作流/ });
  await card.scrollIntoViewIfNeeded();
  assert(await card.isVisible());
  checks.push("The updated workflow appears as a clickable result in its source conversation.");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error("Clipboard denied");
    };
  });
  await copies.first().click();
  await page.getByRole("status").filter({ hasText: "复制代码失败：Clipboard denied" }).waitFor();
  checks.push(
    "Clipboard rejection is reported without an unhandled promise or a false success state.",
  );
  await page.evaluate(() => window.__qa.hub.getState().notify(""));
  await page.waitForFunction(
    () => window.__qa.fixture.pluginVisible && window.__qa.fixture.browserVisible,
  );
  await page.evaluate(() =>
    window.__qa.hub.getState().notify("已安排重试，正在等待上一轮保存完成"),
  );
  const notice = page.locator(".lumo-message");
  await notice.waitFor();
  await page.waitForFunction(
    () => !window.__qa.fixture.pluginVisible && !window.__qa.fixture.browserVisible,
  );
  await page.locator(".plugin-native-backdrop img").waitFor();
  assert(
    await notice.evaluate((node) => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.right - 5, r.top + r.height / 2));
    }),
  );
  await notice.getByRole("button", { name: "关闭提示" }).click();
  await page.waitForFunction(
    () => window.__qa.fixture.pluginVisible && window.__qa.fixture.browserVisible,
  );
  checks.push(
    "A notification captures and parks the overlapping native plugin and hides the native browser, then restores both when dismissed.",
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await copies.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(artifacts, "message-copy-" + theme + ".png") });
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks,
        scriptErrors: errors,
        limitation:
          "Native visibility and capture IPC are controlled; actual macOS webview compositing requires the desktop app.",
      },
      null,
      2,
    ),
  );
  console.log("PASS " + JSON.stringify(checks));
} catch (error) {
  await page.screenshot({ path: join(artifacts, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
