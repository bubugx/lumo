/* eslint-disable no-restricted-syntax -- This file is a browser verification runner. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
const root = fileURLToPath(new URL("../../", import.meta.url));
const output = resolve(
  root,
  process.env.LUMO_MOBILE_PAIRING_QA_OUTPUT || "work/mobile-pairing-delegation-qa",
);
await mkdir(output, { recursive: true });
const contents = `import React from 'react';import{createRoot}from'react-dom/client';import{DevicePage}from'./apps/mobile/DevicePage';
window.__calls=[];window.__invitation=undefined;window.__requests=[];window.__hold=false;window.__failResponse=false;window.__copied='';
window.__state={status:'connected',authorization:'authorized',activeDeviceId:'host-a',pairing:{server:'https://fixture.invalid'},snapshot:{capabilities:['pairing-delegation'],device:{id:'host-a',name:'电脑 A'},sessions:[],agents:[],workspaces:[],updated:Date.now()},devices:[{id:'host-a',name:'电脑 A',status:'connected'}],error:''};
window.__connection={state:window.__state,request:async(method,args={})=>{window.__calls.push({method,args});if(method==='pairing_invitation_create'){window.__invitation={id:'invite-1',link:'lumo://invite?fixture=short-lived-public-invitation',expiresAt:Date.now()+300000,targetDeviceName:'电脑 A',singleUse:true};return structuredClone(window.__invitation)}
if(method==='pairing_invitation_status')return window.__invitation?{invitationId:window.__invitation.id,invitation:window.__invitation,expiresAt:window.__invitation.expiresAt,state:window.__requests.some(r=>r.state==='approved')?'consumed':window.__revoked?'revoked':'active',requests:structuredClone(window.__requests)}:{state:'none',requests:[]};
if(method==='pairing_request_respond'){if(window.__hold)await new Promise(r=>window.__release=r);if(window.__failResponse){window.__failResponse=false;throw Error('connection lost')}const request=window.__requests.find(r=>r.id===args.requestId);if(!request||request.fingerprint!==args.fingerprint)throw Error('fingerprint mismatch');request.state=args.approve?'approved':'rejected';return{resolved:true}}if(method==='pairing_invitation_revoke'){window.__revoked=true;return{revoked:true}}throw Error(method)}};
function Fixture(){const[state,setState]=React.useState(window.__state);const[seed,setSeed]=React.useState(0);window.__render=()=>setState({...window.__state});window.__remount=()=>setSeed(x=>x+1);return <div style={{padding:16,maxWidth:720,margin:'auto'}}><DevicePage key={seed} state={state} connected={state.status==='connected'} busy={false} uploading={false} onReconnect={()=>{}} onDisconnect={()=>{}} onScan={()=>{}} onSelect={()=>{}} onMore={()=>{}}/></div>};createRoot(document.getElementById('root')).render(<Fixture/>);`;
await build({
  absWorkingDir: root,
  stdin: { contents, loader: "tsx", resolveDir: root },
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  outfile: resolve(output, "fixture.js"),
  resolveExtensions: [".web.tsx", ".web.ts", ".tsx", ".ts", ".jsx", ".js"],
  define: { "process.env.NODE_ENV": '"production"', __DEV__: "false" },
  alias: { "react-native": "react-native-web" },
  loader: { ".ttf": "dataurl", ".png": "dataurl" },
  plugins: [
    {
      name: "fixture-boundary",
      setup(builder) {
        builder.onResolve({ filter: /(?:^|\/)connection$/ }, () => ({
          path: "connection",
          namespace: "fixture",
        }));
        builder.onResolve({ filter: /^expo-clipboard$/ }, () => ({
          path: "clipboard",
          namespace: "fixture",
        }));
        builder.onResolve({ filter: /^expo-blur$/ }, () => ({
          path: "blur",
          namespace: "fixture",
        }));
        builder.onResolve({ filter: /^expo-system-ui$/ }, () => ({
          path: "system-ui",
          namespace: "fixture",
        }));
        builder.onResolve({ filter: /^expo-linear-gradient$/ }, () => ({
          path: "gradient",
          namespace: "fixture",
        }));
        builder.onResolve({ filter: /(?:^|\/)MobileIcon$/ }, () => ({
          path: "icons",
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
          loader: "tsx",
          resolveDir: root,
          contents:
            args.path === "connection"
              ? "export const connection={get state(){return window.__connection.state},request:(...args)=>window.__connection.request(...args)}"
              : args.path === "clipboard"
                ? "export const setStringAsync=async(text)=>{window.__copied=text}"
                : args.path === "icons"
                  ? "import React from 'react';import{Link,Monitor,ChevronDown,ChevronUp,Copy,Share,Scan}from'lucide-react';const icons={'desktop-outline':Monitor,'link-outline':Link,'chevron-down':ChevronDown,'chevron-up':ChevronUp,'copy-outline':Copy,'share-outline':Share,'scan-outline':Scan};export default function Icon({name,size,color}){const I=icons[name]||Link;return <I size={size} color={color} aria-hidden='true'/>}"
                  : args.path === "blur"
                    ? "export const BlurView=()=>null"
                    : args.path === "system-ui"
                      ? "export const setBackgroundColorAsync=async()=>{}"
                      : "export const LinearGradient=()=>null",
        }));
      },
    },
  ],
});
const server = createServer(async (request, response) => {
  if (request.url === "/fixture.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(await readFile(resolve(output, "fixture.js")));
    return;
  }
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;background:#fff}*{box-sizing:border-box}#root{min-height:100vh}</style><div id="root"></div><script src="/fixture.js"></script>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({
  locale: "zh-CN",
  viewport: { width: 375, height: 812 },
  isMobile: true,
  hasTouch: true,
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (name) => page.getByRole("button", { name, exact: true });
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await button("添加设备").waitFor();
  assert.equal(await button("让另一台电脑连接这台电脑").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__calls), []);
  await page.evaluate(() => {
    window.__state.snapshot.capabilities.push("remote_screen_v1");
    window.__render();
  });
  await button("让另一台电脑连接这台电脑").click();
  await button("生成 5 分钟连接邀请").click();
  await button("复制连接链接").click();
  assert.match(await page.evaluate(() => window.__copied), /^lumo:\/\/invite/);
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((call) => call.method === "pairing_request_respond").length,
    ),
    0,
  );
  await page.evaluate(() => {
    window.__requests = [
      {
        id: "b",
        deviceName: "身边的电脑 B",
        platform: "macOS",
        fingerprint: "B832 8044 15C0 C7D1 542E 530C 71B7 F123",
        requestedAt: Date.now(),
        expiresAt: Date.now() + 240000,
        state: "pending",
        scopeDescription: "允许访问本机项目与会话、提交协作任务；敏感操作仍遵循目标电脑审批",
      },
    ];
  });
  await button("刷新请求").click();
  await page.getByTestId("pairing-request-b").waitFor();
  for (const width of [320, 375, 430, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: resolve(output, `invitation-${width}.png`), fullPage: true });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
  }
  await button("核对并批准").click();
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((call) => call.method === "pairing_request_respond").length,
    ),
    0,
  );
  await page.evaluate(() => (window.__hold = true));
  await button("批准此电脑连接").click();
  await button("正在批准…").waitFor();
  assert.equal(await button("正在批准…").isDisabled(), true);
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((call) => call.method === "pairing_request_respond").length,
    ),
    1,
  );
  await page.evaluate(() => {
    window.__release();
    window.__hold = false;
  });
  await page.getByText("已批准", { exact: true }).waitFor();
  await page.getByText("已使用，邀请已失效", { exact: false }).waitFor();
  await page.screenshot({ path: resolve(output, "approved.png"), fullPage: true });
  await button("重新生成临时邀请").click();
  await page.evaluate(() => {
    window.__requests = [
      { ...window.__requests[0], state: "pending", expiresAt: Date.now() + 240000 },
    ];
    window.__revoked = false;
  });
  await button("刷新请求").click();
  await button("核对并批准").click();
  await page.evaluate(() => (window.__failResponse = true));
  await button("批准此电脑连接").click();
  await page.getByText(/未能核实授权结果/).waitFor();
  const calls = await page.evaluate(
    () => window.__calls.filter((call) => call.method === "pairing_request_respond").length,
  );
  assert.equal(await button("核对并批准").isDisabled(), true);
  await button("刷新请求").click();
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((call) => call.method === "pairing_request_respond").length,
    ),
    calls,
  );
  await page.evaluate(() => {
    window.__state.status = "offline";
    window.__render();
  });
  await page.getByTestId("pairing-delegation").waitFor({ state: "detached" });
  assert.equal(await button("重新连接").count(), 1);
  await page.evaluate(() => {
    window.__state.status = "connected";
    window.__render();
  });
  await page.evaluate(() => window.__remount());
  await button("让另一台电脑连接这台电脑").click();
  await page.getByTestId("pairing-request-b").waitFor();
  await button("拒绝").click();
  await page.getByText("已拒绝", { exact: true }).waitFor();
  await button("撤销临时邀请").click();
  await page.getByText("已撤销", { exact: false }).waitFor();
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        ok: true,
        widths: [320, 375, 430, 720],
        checks: [
          "existing-scan-preserved",
          "screen-permission-required",
          "explicit-create",
          "copy-invitation",
          "no-automatic-approval",
          "fingerprint-and-scope",
          "explicit-two-step-approval",
          "response-pending-and-no-repeat",
          "uncertain-result-refresh-before-retry",
          "offline-invitation-hidden",
          "restore-invitation",
          "reject-and-revoke",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`Mobile delegation UI verified: ${output}`);
} catch (error) {
  console.error({ errors, body: await page.locator("body").innerText() });
  await page.screenshot({ path: resolve(output, "failure.png"), fullPage: true });
  throw error;
} finally {
  await browser.close();
  server.close();
}
