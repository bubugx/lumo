// Real isolated macOS/Linux App + native IPC + loopback OAuth/MCP. No IPC fixtures.
import { build } from "vite";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth as sdkAuth } from "@modelcontextprotocol/sdk/client/auth.js";
const publicOrigin = process.env.LUMO_QA_CONTROL_ORIGIN || "";
const resultPath =
  process.env.LUMO_QA_CONTROL_RESULT ||
  "work/agent-install-research/control-mcp-native-result.json";
const output = resolve("work/deploy/control-mcp-native"),
  identifier = "studio.lumo.qa.control-mcp";
await rm(join(homedir(), ".lumo/instances", identifier), { recursive: true, force: true });
const temp = await realpath(await mkdtemp(join(tmpdir(), "lumo-control-native-")));
const project = join(temp, "project");
await mkdir(project);
await writeFile(join(project, "readme.md"), "# 原生 MCP 验收\n");
const log = join(temp, "turns.jsonl");
await writeFile(log, "");
const agent = {
  id: "codex",
  name: "编程助手",
  protocol: "codex",
  command: process.execPath,
  args: [resolve("apps/desktop/tests/fixtures/queue-peer.mjs")],
  env: {
    LUMO_QA_QUEUE_LOG: log,
    LUMO_QA_QUEUE_PROJECT: project,
    LUMO_QA_QUEUE_INIT_DELAY: "3000",
    API_KEY: "SECRET_NATIVE_KEY",
  },
};
let finish;
const result = new Promise((done) => (finish = done));
let pending,
  tokens,
  resource,
  clientId,
  cli,
  cliAuthUrl,
  cliOutput = "",
  cliExited,
  cliActiveClientId;
let recoveryTokens,
  recoveryPending,
  recoveryClientId,
  recoveryReport,
  boot = "initial",
  restarts = 0;
let sdkProvider, sdkAuthorization, sdkPending, sdkVerifier, sdkTokens;
const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
const cliName = "lumo_control_qa_" + Date.now();
function cliConfig(client) {
  const args = ["-c", "mcp_servers={}"];
  const settings = {
    ["mcp_servers." + cliName]: {
      url: resource,
      oauth: { client_id: client },
      oauth_resource: resource,
    },
    mcp_oauth_callback_port: 54321,
    mcp_oauth_callback_url: "http://127.0.0.1:54321/callback?existing=1",
  };
  for (const [k, v] of Object.entries(settings)) {
    const toml =
      v && typeof v === "object"
        ? "{" +
          Object.entries(v)
            .map(
              ([key, val]) =>
                key +
                " = " +
                (val && typeof val === "object"
                  ? "{" +
                    Object.entries(val)
                      .map(([k, v]) => k + " = " + JSON.stringify(v))
                      .join(", ") +
                    "}"
                  : JSON.stringify(val)),
            )
            .join(", ") +
          "}"
        : JSON.stringify(v);
    args.push("-c", k + "=" + toml);
  }
  return args;
}
function startCli(client) {
  cliActiveClientId = client;
  const args = [
    ...cliConfig(client),
    "mcp",
    "login",
    cliName,
    "--no-browser",
    "--scopes",
    "lumo:read,lumo:create,lumo:execute",
  ];
  cliOutput = "";
  cli = spawn("codex", args, {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  cliExited = new Promise((done, reject) => {
    cli.on("error", reject);
    cli.on("exit", done);
  });
  cli.stdout.on("data", (part) => (cliOutput += part));
  cli.stderr.on("data", (part) => (cliOutput += part));
  return new Promise((done, reject) => {
    const began = Date.now();
    const timer = setInterval(() => {
      const match = cliOutput.match(/https?:\/\/[^\s]+\/authorize\?[^\s]+/);
      if (match) {
        clearInterval(timer);
        cliAuthUrl = match[0];
        done(new URL(cliAuthUrl).searchParams.get("redirect_uri"));
      } else if (cli.exitCode !== null || Date.now() - began > 20000) {
        clearInterval(timer);
        reject(Error("CLI login did not produce URL: " + cliOutput.slice(-1200)));
      }
    }, 40);
  });
}
async function checkCliTools(client) {
  const child = spawn("codex", [...cliConfig(client), "app-server", "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  const pending = new Map();
  let counter = 0,
    buffer = "",
    stderr = "";
  child.stderr.on("data", (p) => (stderr = (stderr + p).slice(-2000)));
  child.stdout.on("data", (part) => {
    buffer += part;
    while (buffer.includes("\n")) {
      const end = buffer.indexOf("\n"),
        line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (value.id !== undefined && pending.has(value.id)) {
        pending.get(value.id)(value);
        pending.delete(value.id);
      }
    }
  });
  const rpc = async (method, params) => {
    const id = ++counter;
    let timer;
    const response = new Promise((done, reject) => {
      pending.set(id, done);
      timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Codex RPC timeout " + method + " " + stderr));
      }, 20000);
    });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    const value = await response.finally(() => clearTimeout(timer));
    if (value.error) throw Error(method + ": " + JSON.stringify(value.error));
    return value.result;
  };
  try {
    await rpc("initialize", {
      clientInfo: { name: "lumo_control_qa", version: "1" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    const thread = await rpc("thread/start", {
      cwd: project,
      ephemeral: true,
      approvalPolicy: "untrusted",
      sandbox: "read-only",
    });
    const status = await rpc("mcpServerStatus/list", {
      serverName: cliName,
      threadId: thread.thread.id,
      detail: "toolsAndAuthOnly",
    });
    const server = status.data.find((s) => s.name === cliName);
    assert.ok(server, JSON.stringify(status));
    assert.equal(server.authStatus, "oAuth");
    assert.ok(server.tools.lumo_projects, JSON.stringify(server));
    const result = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_projects",
      arguments: {},
    });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.projects[0].id, "p");
    assert.ok(server.tools.lumo_create_thread, JSON.stringify(server));
    const createArgs = {
      requestId: "real-codex-create",
      projectId: "p",
      agentId: "codex",
      name: "真实 CLI 创建",
    };
    const created = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_create_thread",
      arguments: createArgs,
    });
    assert.equal(created.isError, false, JSON.stringify(created));
    assert.equal(created.structuredContent.threadExists, true);
    const retry = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_create_thread",
      arguments: createArgs,
    });
    assert.deepEqual(retry.structuredContent, created.structuredContent);
    const read = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_thread",
      arguments: { threadId: created.structuredContent.threadId },
    });
    assert.equal(read.structuredContent.thread.name, "真实 CLI 创建");
    assert.ok(server.tools.lumo_execute_thread, JSON.stringify(server));
    const executeArgs = {
      requestId: "real-codex-execute",
      threadId: created.structuredContent.threadId,
      text: "TASK_G",
    };
    const executed = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_execute_thread",
      arguments: executeArgs,
    });
    assert.equal(executed.isError, false, JSON.stringify(executed));
    assert.equal(executed.structuredContent.status, "queued");
    const taskArgs = {
      threadId: created.structuredContent.threadId,
      commandId: executed.structuredContent.commandId,
    };
    let completed = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const task = await rpc("mcpServer/tool/call", {
        threadId: thread.thread.id,
        server: cliName,
        tool: "lumo_task",
        arguments: taskArgs,
      });
      assert.equal(task.isError, false, JSON.stringify(task));
      if (task.structuredContent.status === "succeeded") {
        completed = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    assert.ok(completed, "Real Codex delegation did not complete");
    const executeRetry = await rpc("mcpServer/tool/call", {
      threadId: thread.thread.id,
      server: cliName,
      tool: "lumo_execute_thread",
      arguments: executeArgs,
    });
    assert.equal(executeRetry.isError, false, JSON.stringify(executeRetry));
    assert.equal(executeRetry.structuredContent.commandId, executed.structuredContent.commandId);
    return {
      realCodexToolDiscovery: true,
      realCodexToolCall: true,
      realCodexCreate: true,
      realCodexCreateRetry: true,
      realCodexDelegation: true,
      realCodexTaskQuery: true,
      realCodexExecuteRetry: true,
    };
  } finally {
    child.kill();
  }
}
async function checkSdkTools() {
  const client = new McpClient({ name: "lumo-independent-sdk-qa", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), { authProvider: sdkProvider }),
    );
    const tools = await client.listTools();
    assert.ok(tools.tools.some((t) => t.name === "lumo_execute_thread"));
    const projects = await client.callTool({ name: "lumo_projects", arguments: {} });
    assert.equal(projects.isError, false);
    assert.equal(projects.structuredContent.projects[0].id, "p");
    const created = await client.callTool({
      name: "lumo_create_thread",
      arguments: {
        requestId: "sdk-create",
        projectId: "p",
        agentId: "codex",
        name: "独立 SDK 委派",
      },
    });
    assert.equal(created.isError, false);
    const args = {
      requestId: "sdk-task",
      threadId: created.structuredContent.threadId,
      text: "TASK_G",
    };
    const task = await client.callTool({ name: "lumo_execute_thread", arguments: args });
    assert.equal(task.isError, false);
    let done = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const state = await client.callTool({
        name: "lumo_task",
        arguments: { threadId: args.threadId, commandId: task.structuredContent.commandId },
      });
      assert.equal(state.isError, false);
      if (state.structuredContent.status === "succeeded") {
        done = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    assert.ok(done, "SDK task did not complete");
    const retry = await client.callTool({ name: "lumo_execute_thread", arguments: args });
    assert.equal(retry.structuredContent.commandId, task.structuredContent.commandId);
    return {
      independentSdkOAuth: true,
      independentSdkDiscovery: true,
      independentSdkDelegation: true,
      independentSdkTaskQuery: true,
      independentSdkIdempotence: true,
    };
  } finally {
    await client.close();
    sdkTokens = undefined;
    sdkVerifier = undefined;
  }
}
const callback = "http://127.0.0.1:54321/callback?existing=1";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    const body = raw ? JSON.parse(raw) : {};
    let value;
    if (req.url === "/result") {
      res.end("ok");
      finish(body);
      return;
    }
    if (req.url === "/boot") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ boot, ...(recoveryReport || {}) }));
      return;
    }
    if (req.url === "/restart") {
      recoveryReport = body;
      boot = "recovery";
      restarts++;
      res.end("ok");
      native.once("exit", () => {
        native = launchNative();
      });
      native.kill("SIGKILL");
      return;
    }
    if (req.url === "/progress") {
      console.log("PROGRESS", raw);
      if (body.visualReady && native?.pid && process.platform === "darwin") {
        const code = `#import <Foundation/Foundation.h>\n#import <CoreGraphics/CoreGraphics.h>\nint main(){@autoreleasepool{NSArray *rows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionAll,kCGNullWindowID));for(NSDictionary *w in rows){NSDictionary *b=w[(id)kCGWindowBounds];if([w[(id)kCGWindowOwnerPID] intValue]==${native.pid}&&[w[(id)kCGWindowLayer] intValue]==0&&[b[@"Width"] intValue]>=650&&[b[@"Height"] intValue]>=600){printf("%d",[w[(id)kCGWindowNumber] intValue]);break;}}}return 0;}`;
        try {
          const helper = join(temp, "qa-window-id");
          execFileSync(
            "clang",
            [
              "-x",
              "objective-c",
              "-fobjc-arc",
              "-framework",
              "Foundation",
              "-framework",
              "CoreGraphics",
              "-o",
              helper,
              "-",
            ],
            { input: code, timeout: 20000 },
          );
          const id = execFileSync(helper, [], { encoding: "utf8", timeout: 10000 }).trim();
          assert.ok(/^\d+$/.test(id));
          execFileSync(
            "screencapture",
            ["-x", "-l", id, resolve("work/deploy/screenshots/control-mcp-native-dark.png")],
            { timeout: 10000 },
          );
          console.log("QA_WINDOW_CAPTURED");
        } catch (error) {
          console.log("QA_WINDOW_CAPTURE_UNAVAILABLE", String(error));
        }
      }
      res.end("ok");
      return;
    }
    if (req.url === "/authorize") {
      resource = body.resource;
      clientId = body.clientId;
      const url = new URL("/authorize", resource);
      for (const [k, v] of Object.entries({
        response_type: "code",
        client_id: clientId,
        redirect_uri: callback,
        resource,
        scope: "lumo:read lumo:files lumo:create lumo:execute",
        state: "native-state-#-中",
        code_challenge: challenge,
        code_challenge_method: "S256",
      }))
        url.searchParams.set(k, v);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const html = await response.text();
      pending = JSON.parse(html.split("const c=")[1].split(";let stopped")[0]);
      value = { requested: true };
    } else if (req.url === "/exchange") {
      const response = await fetch(new URL("/consent/poll", resource), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id: pending.id, secret: pending.pollSecret }),
      });
      const polled = await response.json();
      assert.equal(polled.status, "redirect");
      const url = new URL(polled.url);
      assert.equal(url.searchParams.get("state"), "native-state-#-中");
      if (body.denied) {
        assert.equal(url.searchParams.get("error"), "access_denied");
        value = { denied: true };
      } else {
        assert.ok(url.searchParams.get("code"));
        const r = await fetch(new URL("/token", resource), {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            redirect_uri: callback,
            resource,
            code: url.searchParams.get("code"),
            code_verifier: verifier,
          }),
        });
        assert.equal(r.status, 200);
        tokens = await r.json();
        assert.ok(tokens.access_token);
        value = { authorized: true };
      }
    } else if (req.url === "/cli-start") {
      value = { callback: await startCli(body.clientId) };
    } else if (req.url === "/cli-authorize") {
      const response = await fetch(cliAuthUrl);
      const html = await response.text();
      assert.equal(response.status, 200, html);
      pending = JSON.parse(html.split("const c=")[1].split(";let stopped")[0]);
      value = { requested: true };
    } else if (req.url === "/cli-finish") {
      const response = await fetch(new URL("/consent/poll", resource), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id: pending.id, secret: pending.pollSecret }),
      });
      const result = await response.json();
      assert.equal(result.status, "redirect");
      cli.stdin.write(result.url + "\n");
      let timer;
      const code = await Promise.race([
        cliExited,
        new Promise(
          (_, reject) =>
            (timer = setTimeout(
              () => reject(Error("CLI completion timeout: " + cliOutput.slice(-1000))),
              20000,
            )),
        ),
      ]).finally(() => clearTimeout(timer));
      assert.equal(code, 0, cliOutput);
      value = { realCodexOAuth: true };
    } else if (req.url === "/cli-tools") {
      value = await checkCliTools(body.clientId);
    } else if (req.url === "/sdk-start") {
      sdkProvider = {
        redirectUrl: callback,
        clientMetadata: {
          client_name: "独立 SDK 验收",
          redirect_uris: [callback],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: "lumo:read lumo:create lumo:execute",
        },
        clientInformation: () => ({ client_id: body.clientId, issuer: new URL(resource).origin }),
        tokens: () => sdkTokens,
        saveTokens: (tokens) => (sdkTokens = tokens),
        state: () => "sdk-state-" + cliName,
        redirectToAuthorization: (url) => (sdkAuthorization = url),
        saveCodeVerifier: (value) => (sdkVerifier = value),
        codeVerifier: () => sdkVerifier,
      };
      assert.equal(await sdkAuth(sdkProvider, { serverUrl: resource }), "REDIRECT");
      const response = await fetch(sdkAuthorization);
      assert.equal(response.status, 200);
      const html = await response.text();
      sdkPending = JSON.parse(html.split("const c=")[1].split(";let stopped")[0]);
      value = { id: sdkPending.id };
    } else if (req.url === "/sdk-finish") {
      const response = await fetch(new URL("/consent/poll", resource), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id: sdkPending.id, secret: sdkPending.pollSecret }),
      });
      const polled = await response.json();
      assert.equal(polled.status, "redirect");
      const url = new URL(polled.url);
      assert.equal(url.searchParams.get("state"), await sdkProvider.state());
      assert.ok(url.searchParams.get("code"));
      assert.equal(
        await sdkAuth(sdkProvider, {
          serverUrl: resource,
          authorizationCode: url.searchParams.get("code"),
        }),
        "AUTHORIZED",
      );
      value = await checkSdkTools();
    } else if (req.url === "/recovery-auth") {
      recoveryClientId = body.clientId;
      const url = new URL("/authorize", resource);
      for (const [k, v] of Object.entries({
        response_type: "code",
        client_id: recoveryClientId,
        redirect_uri: callback,
        resource,
        scope: "lumo:read lumo:create lumo:execute",
        state: "recovery-state",
        code_challenge: challenge,
        code_challenge_method: "S256",
      }))
        url.searchParams.set(k, v);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const html = await response.text();
      recoveryPending = JSON.parse(html.split("const c=")[1].split(";let stopped")[0]);
      value = { id: recoveryPending.id };
    } else if (req.url === "/recovery-exchange") {
      const polled = await fetch(new URL("/consent/poll", resource), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id: recoveryPending.id, secret: recoveryPending.pollSecret }),
      });
      const result = await polled.json();
      assert.equal(result.status, "redirect");
      const url = new URL(result.url);
      const exchanged = await fetch(new URL("/token", resource), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: recoveryClientId,
          redirect_uri: callback,
          resource,
          code: url.searchParams.get("code"),
          code_verifier: verifier,
        }),
      });
      assert.equal(exchanged.status, 200);
      recoveryTokens = await exchanged.json();
      value = { authorized: true };
    } else if (req.url === "/wire") {
      const rows = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const alive = (pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      value = {
        turns: rows.filter((r) => r.kind === "turn").map((r) => ({ task: r.task, pid: r.pid })),
        initialized: rows.filter((r) => r.kind === "initialize").length,
        alivePids: [...new Set(rows.map((r) => r.pid))].filter(alive),
      };
    } else if (req.url === "/rpc" || req.url === "/recovery-rpc") {
      const access = (req.url === "/recovery-rpc" ? recoveryTokens : tokens).access_token;
      const response = await fetch(resource, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + access,
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify(body),
      });
      value = { status: response.status, body: await response.json() };
    } else throw Error("unknown test action");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(value));
  } catch (error) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(error) }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const endpoint = `http://127.0.0.1:${server.address().port}`;
// Reserve a free fixed port; native start validates the port and owns listener.
const reserve = createServer();
await new Promise((done) =>
  reserve.listen(Number(process.env.LUMO_QA_CONTROL_PORT) || 0, "127.0.0.1", done),
);
const port = reserve.address().port;
await new Promise((done) => reserve.close(done));
const source = `
import React from'react';import{createRoot}from'react-dom/client';import{ControlMcpSettings}from'../../../scripts/fixtures/ControlMcpLab';import{useHub}from'./lib/store';import{call}from'./lib/bridge';import{projectHostSessions}from'./lib/host-sessions';import{listen}from'@tauri-apps/api/event';import{initializeTheme}from'./lib/theme';import{getCurrentWindow}from'@tauri-apps/api/window';import{LogicalSize}from'@tauri-apps/api/dpi';import'./styles.less';import'./theme.less';
localStorage.setItem('lumo.telemetry','false');initializeTheme();
const wait=ms=>new Promise(done=>setTimeout(done,ms)),check=(v,m)=>{if(!v)throw Error(m)};
const until=async(fn,label,interval=40)=>{const deadline=Date.now()+16000;while(Date.now()<deadline){const r=await fn();if(r)return r;await wait(interval)}throw Error('等待超时：'+label)};
const post=async(path,body)=>{const r=await fetch(${JSON.stringify(endpoint)}+path,{method:'POST',body:JSON.stringify(body)});const text=await r.text();if(!r.ok)throw Error(text);try{return JSON.parse(text)}catch{return text}};
const button=(text,host=document)=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
const click=(text,host=document)=>{const b=button(text,host);check(b,'未找到按钮 '+text);b.click()};
const enter=(node,value)=>{Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}))};
(async()=>{try{
 const recovered=await post('/boot',{});
 if(recovered.boot==='recovery'){
  await call('control_mcp_toggle',{enabled:true,port:${port},publicOrigin:${JSON.stringify(publicOrigin)}});
  const data=async(name,args)=>{const r=await post('/recovery-rpc',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});check(r.status===200&&!r.body.result.isError,name+' '+JSON.stringify(r));return r.body.result.structuredContent};
  const run=await data('lumo_task',{threadId:recovered.threadId,commandId:recovered.commandId});check(run.status==='interrupted','进程重开后没有标记不确定运行：'+JSON.stringify(run));
  const queued=await data('lumo_task',{threadId:recovered.threadId,commandId:recovered.queuedCommandId});check(queued.status==='queued','崩溃丢失待执行任务');
  const nativeQueue=await call('host_queue_snapshot');check(nativeQueue.sessions.some(s=>s.sessionId===recovered.threadId&&s.paused),'崩溃后队列没有暂停');
  await wait(500);const wire=await post('/wire',{});check(wire.turns.filter(t=>t.task==='TASK_HOLD').length===recovered.holdCount,'宿主重开后自动重复执行在途任务');check(!wire.turns.some(t=>t.task==='TASK_B'),'崩溃后待执行任务未经确认就执行');
  const retry=await data('lumo_execute_thread',recovered.taskArgs);check(retry.commandId===recovered.commandId&&retry.status==='interrupted','重试请求重发不确定任务');
  const removed=await data('lumo_stop_task',{requestId:'recovery-stop',threadId:recovered.threadId,commandId:recovered.queuedCommandId});check(removed.status==='removed','重开后不能移除待执行任务');
  check((await post('/rpc',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'lumo_projects',arguments:{}}})).status===401,'重开后撤销失效');
  await call('control_mcp_revoke',{id:recovered.clientId,client:true});await call('control_mcp_toggle',{enabled:false});
  await post('/result',{...recovered.report,externalCrashRecovery:true,uncertainTaskNotResent:true,queuedTaskPreserved:true,persistedGrantAfterRestart:true,revocationSurvivesRestart:true});return;
 }
 const snapshot={version:1,workspaces:[{id:'p',name:'授权项目',path:${JSON.stringify(project)}}],sessions:[{id:'s',workspaceId:'p',name:'已有会话',mode:'single',agentId:'codex',profileId:'',nativeIds:{},messages:[{id:'m',role:'user',time:1,blocks:[{id:'mb',type:'text',text:'验收消息'}]}],created:1}],agents:[${JSON.stringify(agent)}],profiles:[],roles:[],resources:[],plugins:[],hostEventCursor:0};
 await call('save_state',{snapshot});useHub.setState({page:'settings'});
 createRoot(document.getElementById('root')).render(<div className="settings-content" style={{height:'100%',overflow:'auto'}}><ControlMcpSettings/></div>);
 await until(()=>button('开启接口')&&!button('开启接口').disabled,'初始化');
 check(!(await call('control_mcp_status')).resource,'默认对外监听');
 enter(document.querySelector('[aria-label="本机接口端口"]'),String(${port}));
 enter(document.querySelector('[aria-label="外部 HTTPS 入口"]'),${JSON.stringify(publicOrigin)});await wait(40);click('开启接口');
 await until(()=>button('关闭接口')&&!button('关闭接口').disabled,'开启本机接口');
 ${publicOrigin ? `check((await call('control_mcp_status')).resource===${JSON.stringify(publicOrigin + "/mcp")},'公开资源地址不匹配');click('检查 HTTPS 入口');await until(()=>document.body.textContent.includes('证书与入口检查通过'),'真实 HTTPS 证书及实例检查');` : ""}
 click('登记客户端');await until(()=>document.querySelector('[role="dialog"]'),'登记弹窗');
 enter(document.querySelector('[aria-label="外部客户端名称"]'),'原生验收客户端');enter(document.querySelector('[aria-label="外部客户端回调地址"]'),'https://*.invalid/callback');await wait(40);document.querySelector('.control-dialog').requestSubmit();
 await until(()=>document.querySelector('[role="dialog"] [role="alert"]'),'错误回调在弹窗内显示');await wait(3200);check(document.querySelector('[role="dialog"] [role="alert"]'),'轮询清除了操作错误');
 enter(document.querySelector('[aria-label="外部客户端回调地址"]'),${JSON.stringify(callback)});await wait(40);document.querySelector('.control-dialog').requestSubmit();await until(()=>!document.querySelector('[role="dialog"]'),'登记成功');
 let state=await call('control_mcp_status');check(state.clients.length===1,'客户端登记未保存');
 const start=()=>post('/authorize',{resource:state.resource,clientId:state.clients[0].id});
 await start();await until(()=>button('检查权限'),'本机显示待授权');click('检查权限');await until(()=>document.querySelector('[role="dialog"]'),'批准弹窗');
 check(button('允许所选访问').disabled,'未勾选也能批准');click('拒绝');await until(()=>!document.querySelector('[role="dialog"]'),'拒绝');check((await post('/exchange',{denied:true})).denied,'浏览器未收到拒绝');
 await start();await until(()=>button('检查权限'),'第二次待授权');click('检查权限');await until(()=>document.querySelectorAll('.control-checkbox input').length===5,'精确项目权限');
 for(const box of document.querySelectorAll('.control-checkbox input'))box.click();await wait(40);click('允许所选访问');await until(()=>!document.querySelector('[role="dialog"]'),'批准成功');
 check((await post('/exchange',{})).authorized,'OAuth 交换失败');
 const rpc=async(name,args)=>post('/rpc',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
 const projects=await rpc('lumo_projects',{});check(projects.body.result.structuredContent.projects[0].id==='p','未读取真实保存项目');
 const thread=await rpc('lumo_thread',{threadId:'s'});check(thread.body.result.structuredContent.messages[0].blocks[0]==='验收消息','未读取真实会话');
 const file=await rpc('lumo_read_file',{projectId:'p',path:'readme.md'});check(file.body.result.structuredContent.text==='# 原生 MCP 验收\\n','未读取真实文件');
 const forbidden=await rpc('lumo_thread',{threadId:'foreign'});check(forbidden.body.result.isError,'跨项目会话未拒绝');
 check(!JSON.stringify(await rpc('lumo_providers',{})).includes('SECRET_NATIVE'),'泄露原生配置');
 const records=[];const unlisten=await listen('host-record',event=>records.push(event.payload));
 const createArgs={requestId:'native-create',projectId:'p',agentId:'codex',name:'外部创建任务'};
 const creation=await rpc('lumo_create_thread',createArgs);check(!creation.body.result.isError,'原生创建失败 '+JSON.stringify(creation));const created=creation.body.result.structuredContent;
 await until(()=>records.some(e=>e.commandId===created.commandId),'真实创建事件');
 const event=records.find(e=>e.commandId===created.commandId);const projection=projectHostSessions(snapshot,event);check(projection.sessions.some(s=>s.id===created.threadId),'客户端不能投影新会话');check(projection.sessions[0].id==='s','新会话覆盖旧会话');
 const persisted=await call('load_state');check(persisted.hostEventCursor===0,'创建错误推进了执行游标');check(persisted.hostSessionRevision===1,'创建未持久化结构版本');const newThread=persisted.sessions.find(s=>s.id===created.threadId);check(newThread.permissionMode==='ask'&&newThread.mode==='single'&&newThread.messages.length===0,'新会话默认权限或内容无效');check(useHub.getState().page==='settings','创建切换了当前页面');
 const duplicate=await rpc('lumo_create_thread',createArgs);check(JSON.stringify(duplicate.body.result.structuredContent)===JSON.stringify(created),'原生重复创建未返回相同回执');check(records.filter(e=>e.commandId===created.commandId).length===1,'原生重复创建再次发出事件');
 check((await rpc('lumo_create_thread',{...createArgs,name:'不同内容'})).body.result.isError,'同请求不同内容未拒绝');check((await rpc('lumo_create_thread',{...createArgs,requestId:'escape',cwd:'/'})).body.result.isError,'允许指定外部目录');
 persisted.sessions=persisted.sessions.filter(s=>s.id!==created.threadId);await call('save_state',{snapshot:persisted});const deletedRetry=await rpc('lumo_create_thread',createArgs);check(deletedRetry.body.result.structuredContent.threadExists===false,'重试恢复已删除会话');unlisten();
 // Real native worker + stdio peer, driven only by authenticated HTTP while
 // the renderer stays on settings. No renderer execution callbacks are used.
 const data=async(name,args)=>{const r=await rpc(name,args);check(!r.body.result.isError,name+' '+JSON.stringify(r));return r.body.result.structuredContent};
 const workThread=await data('lumo_create_thread',{...createArgs,requestId:'native-execution',name:'外部执行任务'});
 const executeArgs={requestId:'execute-one',threadId:workThread.threadId,text:'TASK_A'};
 const execution=await data('lumo_execute_thread',executeArgs);check(execution.status==='queued','未持久入队');
 await until(async()=>(await data('lumo_task',{threadId:workThread.threadId,commandId:execution.commandId})).status==='succeeded','外部任务真实完成',250);
 const executionRetry=await data('lumo_execute_thread',executeArgs);check(executionRetry.commandId===execution.commandId,'执行重试创建新运行');
 check((await post('/wire',{})).turns.filter(t=>t.task==='TASK_A').length===1,'重复请求再次发送 CLI 任务');
 check((await rpc('lumo_execute_thread',{...executeArgs,requestId:'unsafe-execute',permissionMode:'full'})).body.result.isError,'外部任务提升了权限');
 const hold=await data('lumo_execute_thread',{requestId:'hold',threadId:workThread.threadId,text:'TASK_HOLD'});
 const holdWire=await until(async()=>{const wire=await post('/wire',{});return wire.turns.find(t=>t.task==='TASK_HOLD')},'真实运行中的 CLI');
 const queued=await data('lumo_execute_thread',{requestId:'queued',threadId:workThread.threadId,text:'TASK_B'});
 check((await data('lumo_task',{threadId:workThread.threadId,commandId:queued.commandId})).status==='queued','查询未开始任务失败');
 const removeArgs={requestId:'remove-queued',threadId:workThread.threadId,commandId:queued.commandId};
 const removed=await data('lumo_stop_task',removeArgs);check(removed.status==='removed','未移除待执行任务');check(JSON.stringify(await data('lumo_stop_task',removeArgs))===JSON.stringify(removed),'停止重试不幂等');
 const stop=await data('lumo_stop_task',{requestId:'stop-running',threadId:workThread.threadId,commandId:hold.commandId});check(stop.status==='cancel_requested','没有区分请求停止与真实停止');
 await until(async()=>(await data('lumo_task',{threadId:workThread.threadId,commandId:hold.commandId})).status==='cancelled','实际运行停止',250);
 await until(async()=>!(await post('/wire',{})).alivePids.includes(holdWire.pid),'实际子进程退出');
 check(!(await post('/wire',{})).turns.some(t=>t.task==='TASK_B'),'移除的任务仍执行');
 check(useHub.getState().page==='settings','任务派发切换前台页面');
 // The installed Codex CLI performs its own discovery, PKCE and token exchange.
 const cliClient=await call('control_mcp_register',{name:'真实 Codex CLI 验收',redirectUris:[${JSON.stringify(callback)}]});
 const cliStarted=await post('/cli-start',{clientId:cliClient.id});await call('control_mcp_update_client',{id:cliClient.id,redirectUris:[cliStarted.callback]});await post('/cli-authorize',{});await until(()=>button('检查权限'),'真实 CLI 授权申请');click('检查权限');await until(()=>document.querySelectorAll('.control-checkbox input').length===4,'CLI 请求读取创建和执行权限');for(const box of document.querySelectorAll('.control-checkbox input'))box.click();await wait(40);click('允许所选访问');await until(()=>!document.querySelector('[role="dialog"]'),'真实 CLI 本机批准');check((await post('/cli-finish',{})).realCodexOAuth,'真实 CLI 登录失败');
 const cliTools=await post('/cli-tools',{clientId:cliClient.id});check(cliTools.realCodexToolDiscovery&&cliTools.realCodexToolCall,'真实 CLI 工具发现或调用失败');await call('control_mcp_revoke',{id:cliClient.id,client:true});
 const sdkClient=await call('control_mcp_register',{name:'独立 MCP SDK 验收',redirectUris:[${JSON.stringify(callback)}]});
 const sdkStarted=await post('/sdk-start',{clientId:sdkClient.id});await call('control_mcp_decide',{id:sdkStarted.id,allow:true,projectIds:['p'],scopes:['lumo:read','lumo:create','lumo:execute']});
 const sdkTools=await post('/sdk-finish',{});check(sdkTools.independentSdkDelegation,'独立 SDK 不能委派任务');await call('control_mcp_revoke',{id:sdkClient.id,client:true});
 document.querySelector('[aria-label="刷新外部访问"]').click();await until(()=>button('撤销'),'授权记录');click('撤销');await until(()=>button('确认撤销'),'撤销确认');click('取消');await until(()=>!document.querySelector('[role="dialog"]'),'取消撤销');
 check((await rpc('lumo_projects',{})).status===200,'取消撤销仍然失效');
 const deniedThread=await data('lumo_create_thread',{...createArgs,requestId:'deny-during-init',name:'初始化撤销任务'});
 const beforeInit=(await post('/wire',{})).initialized;
 const deniedTask=await data('lumo_execute_thread',{requestId:'revoke-task',threadId:deniedThread.threadId,text:'TASK_REVOKED'});
 await until(async()=>(await post('/wire',{})).initialized>beforeInit,'进入慢速初始化');
 click('撤销');await until(()=>button('确认撤销'),'再次确认');click('确认撤销');await until(()=>!document.querySelector('[role="dialog"]'),'撤销完成');check((await rpc('lumo_projects',{})).status===401,'撤销后仍可访问');check((await rpc('lumo_create_thread',{...createArgs,requestId:'revoked'})).status===401,'撤销后仍可创建');
 await until(async()=>{const replay=await call('host_event_replay',{cursor:0,limit:500});return replay.events.some(e=>e.commandId===deniedTask.commandId&&e.kind==='agent.done'&&e.data.status==='error')},'初始化后拦截撤销任务');
 check(!(await post('/wire',{})).turns.some(t=>t.task==='TASK_REVOKED'),'撤销后仍向 CLI 派发任务');
 click('修改回调');await until(()=>document.querySelector('[role="dialog"]'),'编辑登记回调');check(document.querySelector('[aria-label="外部客户端回调地址"]').value===${JSON.stringify(callback)},'未显示已登记回调');check(document.querySelector('[aria-label="外部客户端名称"]').disabled,'修改回调允许更换客户端身份');enter(document.querySelector('[aria-label="外部客户端回调地址"]'),'http://127.0.0.1:54444/new');await wait(40);click('保存回调并撤销原授权');await until(()=>!document.querySelector('[role="dialog"]'),'更新回调');check((await call('control_mcp_status')).clients.find(c=>c.id===state.clients[0].id).redirectUris[0]==='http://127.0.0.1:54444/new','回调未实际持久保存');
 enter(document.querySelector('[aria-label="搜索客户端、授权或项目"]'),'不存在');await wait(60);check(document.body.textContent.includes('没有匹配的客户端'),'搜索失效');enter(document.querySelector('[aria-label="搜索客户端、授权或项目"]'),'');await wait(60);
 click('登记客户端');await until(()=>document.querySelector('[role="dialog"]'),'切页测试');useHub.setState({page:'workbench'});await until(()=>!document.querySelector('[role="dialog"]'),'切页关闭授权弹窗');useHub.setState({page:'settings'});
 document.documentElement.dataset.theme='dark';await getCurrentWindow().setSize(new LogicalSize(700,760));await wait(150);check(document.querySelector('.control-mcp-settings').scrollWidth<=document.querySelector('.control-mcp-settings').clientWidth+1,'窄窗口横向溢出');
 ${process.env.LUMO_QA_VISUAL === "1" ? "await call('focus_main');await wait(250);await post('/progress',{visualReady:true});await wait(1000);" : ""}
 click('关闭接口');await until(()=>button('开启接口')&&!button('开启接口').disabled,'关闭监听');
 const report={passed:true,nativeIpc:true,realLoopbackOAuth:${!publicOrigin},realHttpsOAuth:${!!publicOrigin},httpsEndpointVerification:${!!publicOrigin},exactCallback:true,localConsent:true,denial:true,pkceExchange:true,realCodexOAuth:true,...cliTools,nativeCreate:true,createPersists:true,createEventProjection:true,preservedTranscriptCursor:true,createRetry:true,deletedThreadNotResurrected:true,createRevocation:true,projectRead:true,threadRead:true,fileRead:true,noConfigSecrets:true,revocation:true,cancelConfirmation:true,callbackEditing:true,search:true,crossPageDialog:true,narrowDarkLayout:true,registrationErrorPersists:true,disabledByDefault:true,explicitShutdown:true,externalExecution:true,executionIdempotence:true,backgroundDispatchOnSettings:true,queuedTaskQuery:true,queuedStop:true,runningStop:true,actualChildExit:true,revocationDuringInitialization:true};
 // Keep the OAuth client/tokens in the independent HTTP process, then kill
 // the whole host while a real CLI task is in flight and another is queued.
 await call('control_mcp_toggle',{enabled:true,port:${port},publicOrigin:${JSON.stringify(publicOrigin)}});
 const recoveryClient=await call('control_mcp_register',{name:'崩溃恢复验收',redirectUris:[${JSON.stringify(callback)}]});
 const recoveryAuth=await post('/recovery-auth',{clientId:recoveryClient.id});
 await call('control_mcp_decide',{id:recoveryAuth.id,allow:true,projectIds:['p'],scopes:['lumo:read','lumo:create','lumo:execute']});check((await post('/recovery-exchange',{})).authorized,'恢复测试授权失败');
 const recoveryData=async(name,args)=>{const r=await post('/recovery-rpc',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});check(r.status===200&&!r.body.result.isError,name+' '+JSON.stringify(r));return r.body.result.structuredContent};
 const recoveryThread=await recoveryData('lumo_create_thread',{...createArgs,requestId:'crash-thread',name:'崩溃恢复任务'});
 const holdCount=(await post('/wire',{})).turns.filter(t=>t.task==='TASK_HOLD').length+1;
 const taskArgs={requestId:'crash-hold',threadId:recoveryThread.threadId,text:'RECOVERY TASK_HOLD'};
 const crashRun=await recoveryData('lumo_execute_thread',taskArgs);
 await until(async()=>(await post('/wire',{})).turns.filter(t=>t.task==='TASK_HOLD').length===holdCount,'崩溃前真实任务派发');
 const crashQueued=await recoveryData('lumo_execute_thread',{requestId:'crash-queued',threadId:recoveryThread.threadId,text:'TASK_B'});
 await post('/restart',{report:{...report,...sdkTools},threadId:recoveryThread.threadId,commandId:crashRun.commandId,queuedCommandId:crashQueued.commandId,holdCount,taskArgs,clientId:recoveryClient.id});
}catch(error){await post('/result',{passed:false,error:String(error),stack:String(error.stack||''),body:document.body.innerText.slice(-3500)});}})();`;
let native;
const launchNative = () =>
  spawn(resolve("apps/desktop/src-tauri/target/debug/lumo"), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
try {
  await build({
    root: resolve("apps/desktop"),
    configFile: resolve("apps/desktop/vite.config.ts"),
    build: { outDir: output, emptyOutDir: true, minify: false, reportCompressedSize: false },
    plugins: [
      {
        name: "control-qa-entry",
        enforce: "pre",
        transform(code, id) {
          if (id === resolve("apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
  const config = join(output, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: "Lumo External Access QA",
      identifier,
      build: { beforeBuildCommand: "", frontendDist: output },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: { windows: [{ label: "main", title: "Lumo 外部访问验收", width: 1000, height: 900 }] },
    }),
  );
  await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve("node_modules/@tauri-apps/cli/tauri.js"),
        "build",
        "--debug",
        "--no-bundle",
        "--config",
        config,
      ],
      { cwd: resolve("apps/desktop"), stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(Error("native build " + code))));
  });
  native = launchNative();
  let timer;
  const report = await Promise.race([
    result,
    new Promise(
      (_, reject) =>
        (timer = setTimeout(() => reject(Error("native control MCP timeout")), 120000)),
    ),
  ]).finally(() => clearTimeout(timer));
  await writeFile(
    resultPath,
    JSON.stringify(
      {
        ...report,
        engine: `actual ${process.platform} ${process.arch} App/WebKit/native IPC/Codex CLI/MCP SDK`,
        transport: publicOrigin ? "public HTTPS" : "loopback HTTP",
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(restarts, 1);
  console.log("PASS", report);
} finally {
  cli?.kill();
  native?.kill();
  server.close();
  if (cliActiveClientId) {
    await new Promise((done, reject) => {
      const clean = spawn("codex", [...cliConfig(cliActiveClientId), "mcp", "logout", cliName], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      clean.stdout.on("data", (p) => (output += p));
      clean.stderr.on("data", (p) => (output += p));
      clean.once("error", reject);
      clean.once("exit", (code) =>
        code === 0
          ? (console.log("CLI_QA_CREDENTIALS_REMOVED"), done())
          : reject(Error("QA credential cleanup failed: " + output)),
      );
    });
  }
  await rm(temp, { recursive: true, force: true });
}
