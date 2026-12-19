// Production installer UI; only native IPC is simulated. Real Node/npm
// execution is verified by cli_install::node_runtime's native acceptance test.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";

const output = resolve(process.env.LUMO_CLI_ENV_QA_OUTPUT || "work/qa/cli-clean-environment");
const temp = await mkdtemp(join(tmpdir(), "lumo-cli-environment-"));
await mkdir(output, { recursive: true });
const catalog = JSON.parse(
  await readFile("apps/desktop/src-tauri/resources/cli-installers.json", "utf8"),
);
const version = JSON.parse(
  await readFile("apps/desktop/src-tauri/resources/cli-node-runtime.json", "utf8"),
).version;
const source = `import React from 'react';import{createRoot}from'react-dom/client';
import{CliManager}from'./components/CliManager';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const params=new URLSearchParams(location.search),system=params.get('system')||'macos',architecture=params.get('arch')||'aarch64';
let installed=params.has('existing')?[{agentId:'codex',methodId:'managed-npm',managed:true,version:'fixture-1.0.0'}]:[];
const calls=[],tasks=new Map();globalThis.environmentQA={calls};useHub.setState({detections:[],detect:async()=>{}});
globalThis.__environmentInvoke=async(command,args)=>{
 calls.push({command,args});
 if(command==='cli_install_catalog')return{catalog:${JSON.stringify(catalog)},system,architecture};
 if(command==='cli_install_inventory')return{installations:installed,discovered:installed.map(item=>({agentId:item.agentId,path:'/fixture/'+item.agentId}))};
 if(command==='installation_tasks')return[];
 if(command==='cli_install_plan')return{...args,digest:'fixture-review',packages:{'@google/gemini-cli':'fixture-1.0.0'},dependencies:{},nodeRuntime:args.methodId==='managed-npm'&&args.action!=='remove'?{version:${JSON.stringify(version)}}:undefined,blockers:params.has('blocked')?['此系统没有适配的运行环境']:[],notice:'界面验收夹具，不执行真实安装。'};
 if(command==='cli_install_execute'){installed=[{agentId:args.agentId,methodId:args.methodId,managed:true,version:'fixture-1.0.0'}];const task={id:args.taskId,phase:'succeeded',detail:'安装完成',logs:'',cancelRequested:false};tasks.set(args.taskId,task);return task;}
 if(command==='installation_task')return tasks.get(args.taskId)||null;
 if(command==='browser_external')return;
 throw Error('Unexpected '+command);
};createRoot(document.getElementById('root')).render(<CliManager onClose={()=>{}}/>);`;

let vite, browser;
const errors = [],
  checks = [];
try {
  vite = await createServer({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    cacheDir: join(temp, "vite"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
    plugins: [
      {
        name: "cli-environment-fixture",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
          if (id === resolve("apps/desktop/src/lib/bridge.ts"))
            return code.replace(
              "if (desktop) {",
              "if ((globalThis as any).__environmentInvoke) return (globalThis as any).__environmentInvoke(command,args);if (desktop) {",
            );
        },
      },
    ],
  });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  page.on("pageerror", (error) => errors.push(error.message));
  const row = (name) =>
    page
      .locator(".cli-installer-list")
      .getByRole("button", { name: new RegExp(`^${name}(?: |$)`) });
  const method = page.getByRole("combobox", { name: "官方安装方式", exact: true });
  for (const system of ["macos", "windows"]) {
    await page.goto(`${url}/?system=${system}&arch=x86_64`);
    await row("Codex").click();
    assert.match(await method.innerText(), /官方安装脚本/);
    await row("Cursor").click();
    assert.match(await method.innerText(), /官方独立压缩包/);
    await row("Qwen Code").click();
    assert.match(await method.innerText(), system === "windows" ? /Lumo 隔离安装/ : /官方安装脚本/);
    await row("Gemini CLI").click();
    await page.getByRole("button", { name: "检查安装计划", exact: true }).click();
    await page
      .getByText(`将自动安装私有 Node.js ${version} 和 npm，无需预装环境。`, { exact: true })
      .waitFor();
    assert.equal(await page.locator(".cli-plan-details").getAttribute("open"), null);
    assert.equal(
      await page.getByRole("button", { name: "确认安装", exact: true }).isEnabled(),
      true,
    );
    if (system === "windows") {
      await page.setViewportSize({ width: 480, height: 850 });
      await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    }
    assert.equal(
      await page.locator(".cli-manager").evaluate((el) => el.scrollWidth > el.clientWidth),
      false,
    );
    await page.screenshot({ path: join(output, `private-node-${system}.png`) });
    await page.getByRole("button", { name: "确认安装", exact: true }).click();
    await page
      .locator(".installation-progress")
      .getByRole("status")
      .filter({ hasText: "安装完成" })
      .waitFor();
    const request = await page.evaluate(
      () => globalThis.environmentQA.calls.find((c) => c.command === "cli_install_execute").args,
    );
    assert.equal(request.methodId, "managed-npm");
    assert.equal(request.expectedDigest, "fixture-review");
    assert.equal("command" in request, false);
    assert.equal("url" in request, false);
    checks.push(
      `${system}: standalone default, visible private runtime notice, install enabled without system Node/npm, reviewed IDs only across IPC`,
    );
    await page.setViewportSize({ width: 1100, height: 900 });
  }
  await page.goto(`${url}/?system=macos&existing=1`);
  await page.getByRole("button", { name: "已安装", exact: true }).click();
  await row("Codex").click();
  await page.getByRole("button", { name: "检查更新计划", exact: true }).click();
  await page.getByRole("button", { name: "确认更新", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () =>
        globalThis.environmentQA.calls.find((c) => c.command === "cli_install_plan").args.methodId,
    ),
    "managed-npm",
  );
  checks.push("Existing npm installations keep their original update method");
  await page.goto(`${url}/?system=windows&blocked=1`);
  await row("Gemini CLI").click();
  await page.getByRole("button", { name: "检查安装计划", exact: true }).click();
  await page.getByText("此系统没有适配的运行环境", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "确认安装", exact: true }).isDisabled(),
    true,
  );
  checks.push("Unrelated platform blockers still prevent installation");
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "ui-verification.json"),
    JSON.stringify(
      { passed: true, checks, errors, nativeIPC: "fixture", productionComponents: true },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: true, checks, errors }));
} finally {
  await browser?.close();
  await vite?.close();
  await rm(temp, { recursive: true, force: true });
}
