import { readFile, mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const out = process.env.LUMO_DEPLOY_QA_OUTPUT
  ? pathToFileURL(resolve(process.env.LUMO_DEPLOY_QA_OUTPUT) + sep)
  : new URL("../../../work/deploy-plugin-20261114/", import.meta.url);
const engine = process.env.LUMO_DEPLOY_QA_BROWSER === "webkit" ? "webkit" : "chromium";
const { chromium, webkit } = process.env.LUMO_QA_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
  : await import("playwright");
await mkdir(out, { recursive: true });
const panel = await readFile(new URL("../panel.html", import.meta.url), "utf8"),
  script = await readFile(new URL("../index.js", import.meta.url), "utf8");
const browser = await (engine === "webkit"
  ? webkit.launch({ headless: true })
  : chromium.launch({ channel: "chrome", headless: true }));
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const switchLanguage = (locale) =>
    page.evaluate((next) => {
      document.documentElement.lang = next;
      window.dispatchEvent(new Event("lumo:language-change"));
    }, locale);
  await page.setContent(panel);
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-lumo-plugin", "");
    document.documentElement.lang = "zh-CN";
    const vars = {
      surface: "#ffffff",
      soft: "#f7f7f8",
      text: "#303134",
      muted: "#777b82",
      border: "#e6e7e9",
      accent: "#637b6a",
      "on-accent": "#ffffff",
    };
    for (const [k, v] of Object.entries(vars))
      document.documentElement.style.setProperty("--" + k, v);
    const db = {
      servers: [],
      environments: [],
      jobs: [],
      bound: "",
      draft: "",
    };
    window.__deploy = db;
    window.lumo = {
      on: () => () => {},
      invoke: async (method, a = {}) => {
        if (method === "resource.read") return null;
        if (method === "context.read") return { sessionId: "a", sessionName: "网站生产部署" };
        if (method === "composer.write") {
          db.draft = a.text;
          return { ok: true };
        }
        const action = method.slice(7);
        if (action === "catalog") return structuredClone(db);
        if (action === "context")
          return {
            environment: db.environments.find((e) => e.id === db.bound) || null,
            servers: db.servers,
          };
        if (action === "history") return structuredClone(db.jobs);
        if (action === "fingerprint") return { fingerprint: "SHA256:" + "A".repeat(43) };
        if (action === "server_save") {
          const { id = "server-1", name, host, port, username, os, auth, fingerprint } = a;
          const server = {
            id,
            name,
            host,
            port,
            username,
            os,
            auth,
            fingerprint,
          };
          db.servers = db.servers.filter((s) => s.id !== id).concat(server);
          return server;
        }
        if (action === "environment_save") {
          const env = { ...a, id: a.id || "environment-1" };
          db.environments = [env];
          return env;
        }
        if (action === "bind") {
          db.bound = a.environmentId;
          return {
            environment: db.environments.find((e) => e.id === db.bound) || null,
            servers: db.servers,
          };
        }
        if (action === "job") return structuredClone(db.jobs.find((j) => j.id === a.id));
        if (action === "cancel") {
          const j = db.jobs.find((j) => j.id === a.id);
          j.status = "cancelled";
          j.detail = "已发送终止信号";
          return structuredClone(j);
        }
        if (["inspect", "exec", "service", "transfer", "retry"].includes(action)) {
          const j = {
            id: "job-" + db.jobs.length,
            serverId: a.serverId || "server-1",
            action,
            created: Date.now(),
            status: "running",
            detail: "正在执行远端命令",
            output: "connecting...",
          };
          db.jobs.unshift(j);
          setTimeout(() => {
            if (j.status === "running") {
              j.status = action === "retry" ? "succeeded" : "failed";
              j.exitCode = action === "retry" ? 0 : 7;
              j.detail = action === "retry" ? "远端命令执行完成" : "远端命令返回非零退出码";
              j.output = "Linux 6.8\nnginx: configuration test failed";
            }
          }, 500);
          return structuredClone(j);
        }
        return { ok: true };
      },
    };
  });
  await page.addScriptTag({ content: script });
  await page.getByRole("button", { name: "添加服务器", exact: true }).click();
  await page.getByLabel("名称", { exact: true }).fill("生产节点 01");
  await page.getByLabel("地址", { exact: true }).fill("203.0.113.12");
  await switchLanguage("en");
  const serverDialog = page.getByRole("dialog", { name: "Add server", exact: true });
  assert.equal(await serverDialog.getByLabel("Name", { exact: true }).inputValue(), "生产节点 01");
  assert.equal(await serverDialog.getByLabel("Host", { exact: true }).inputValue(), "203.0.113.12");
  await switchLanguage("zh-CN");
  await page.getByLabel("密码", { exact: true }).fill("fixture-secret");
  await page.getByRole("combobox", { name: "服务器系统", exact: true }).click();
  await page.getByRole("option", { name: "Windows（OpenSSH）", exact: true }).click();
  await page.getByRole("combobox", { name: "服务器系统", exact: true }).click();
  await page.getByRole("option", { name: "Linux / macOS / BSD", exact: true }).click();
  await page.getByRole("button", { name: "获取并确认", exact: true }).click();
  await page.getByRole("button", { name: "确认指纹", exact: true }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "服务器", exact: true }).click();
  await page.getByRole("button", { name: "编辑 生产节点 01", exact: true }).click();
  assert.equal(await page.getByLabel("密码（留空保留）").inputValue(), "");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "环境与集群", exact: true }).click();
  await page.getByRole("button", { name: "新建环境", exact: true }).first().click();
  await page.getByLabel("环境名称", { exact: true }).fill("生产集群");
  await page.getByRole("combobox", { name: "环境类型", exact: true }).click();
  await page.getByRole("option", { name: "服务器集群", exact: true }).click();
  await page.getByRole("combobox", { name: "环境阶段", exact: true }).click();
  await page.getByRole("option", { name: "生产", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByLabel("生产节点 01 节点职责").fill("control-plane");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "用于当前会话", exact: true }).click();
  await page.getByRole("button", { name: "概览", exact: true }).click();
  await page.getByRole("button", { name: "交给部署工程师", exact: true }).click();
  assert((await page.evaluate(() => window.__deploy.draft)).includes("deploy_context"));
  const navAlignment = await page.locator(".deploy-nav .nav-item").evaluateAll((items) =>
    items.map((item) => ({
      icon: item.querySelector("svg").getBoundingClientRect().left,
      text: item.querySelector("span").getBoundingClientRect().left,
    })),
  );
  assert.equal(new Set(navAlignment.map((item) => item.icon)).size, 1);
  assert.equal(new Set(navAlignment.map((item) => item.text)).size, 1);
  while (await page.locator(".lumo-message button").count())
    await page
      .locator(".lumo-message button")
      .first()
      .click({ timeout: 1000 })
      .catch(() => {});
  await page.screenshot({ path: new URL("overview-light.png", out).pathname });
  await page.getByRole("button", { name: "检查", exact: true }).click();
  await page.getByRole("dialog").locator(".status.failed").waitFor();
  await switchLanguage("en");
  const runDialog = page.getByRole("dialog", { name: "Run details", exact: true });
  assert.equal(await runDialog.locator(".status.failed").innerText(), "Failed");
  assert.equal(await runDialog.getByText("生产节点 01", { exact: true }).count(), 1);
  await switchLanguage("zh-CN");
  assert.equal(
    await page
      .locator(".job-meta")
      .innerText()
      .then((s) => s.includes("7")),
    true,
  );
  await page.getByRole("button", { name: "重新执行", exact: true }).click();
  await page.getByRole("dialog").locator(".status.succeeded").waitFor();
  await page.screenshot({ path: new URL("job-detail.png", out).pathname });
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();
  await page.evaluate(() => {
    for (const [k, v] of Object.entries({
      surface: "#202124",
      soft: "#292a2e",
      text: "#eaebee",
      muted: "#a6aab1",
      border: "#393c42",
      accent: "#b0c4b7",
      "on-accent": "#202b24",
    }))
      document.documentElement.style.setProperty("--" + k, v);
    document.documentElement.style.colorScheme = "dark";
  });
  await page.screenshot({ path: new URL("overview-dark.png", out).pathname });
  await page.getByRole("button", { name: "执行与传输", exact: true }).click();
  await page.getByLabel("Shell 脚本", { exact: true }).fill("echo deploy");
  await page.getByRole("button", { name: "执行", exact: true }).click();
  await page.getByRole("button", { name: "取消执行", exact: true }).click();
  await page.getByRole("dialog").locator(".status.cancelled").waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: new URL("mobile.png", out).pathname });
  assert.deepEqual(errors, []);
  await writeFile(
    new URL("browser-result.json", out),
    JSON.stringify(
      {
        errors,
        engine,
        liveLanguageSwitchPreservesDraftAndJob: true,
        dialogs: true,
        selectInDialog: true,
        serverCredentialNotReturned: true,
        environmentBinding: true,
        jobFailureRetryCancel: true,
        mobileNoOverflow: true,
      },
      null,
      2,
    ),
  );
  console.log("Deployment UI browser flows passed");
} finally {
  await browser.close();
}
