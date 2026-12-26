/* eslint-disable no-restricted-syntax -- This file drives the bundled plugin in a browser. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import less from "less";

const output = resolve(process.env.LUMO_GIT_LANGUAGE_QA || "work/git-workspace-language-qa");
const themeFile = fileURLToPath(new URL("../../../apps/desktop/src/theme.less", import.meta.url));
const [panel, bundle, themeSource] = await Promise.all([
  readFile(new URL("../panel.html", import.meta.url), "utf8"),
  readFile(new URL("../index.js", import.meta.url), "utf8"),
  readFile(themeFile, "utf8"),
]);
const themeCss = (await less.render(themeSource, { filename: themeFile })).css;
await mkdir(output, { recursive: true });

const branch = "feature/本地化";
const file = "src/本地化.ts";
const date = "2025-12-14T03:04:00Z";
const repositoryUrl = "https://github.com/example/repository";
const repository = {
  id: "qa-repository",
  name: "示例仓库",
  path: "/qa/repository",
  branch,
  head: "a".repeat(40),
  version: "qa-index-version",
  ahead: 1,
  behind: 0,
  upstream: `origin/${branch}`,
  remotes: [{ name: "origin", url: repositoryUrl }],
  files: [{ path: file, index: "M", tree: "M" }],
};
const parent = "b".repeat(40);
const patch = "@@ -1 +1 @@\n-原始内容\n+用户修改\n";
const commit = {
  sha: repository.head,
  parents: [parent],
  date,
  author: "示例作者",
  subject: "用户提交标题",
  refs: `HEAD -> ${branch}`,
};
const requestItem = {
  id: "17",
  number: 17,
  title: "用户提交的合并请求",
  body: "用户编写的原始描述",
  state: "open",
  author: "示例作者",
  sourceBranch: branch,
  targetBranch: "main",
  repositoryUrl,
  headSha: repository.head,
  webUrl: `${repositoryUrl}/pull/17`,
  updatedAt: date,
  draft: false,
};
const files = [{ path: file, status: "M", patch, truncated: false }];
const pageOf = (items) => ({ items, page: 1, hasNext: false });
const responses = {
  "git.context": { repository, sessionId: "qa-session", canWrite: true, recording: true },
  "git.refs": [
    {
      ref: `refs/heads/${branch}`,
      name: branch,
      sha: repository.head,
      upstream: repository.upstream,
    },
    { ref: "refs/heads/main", name: "main", sha: parent },
  ],
  "git.diff": { patch },
  "git.graph": { commits: [commit], hasMore: false },
  "git.commitDiff": { target: repository.head, files, patch },
  "git.compare": { base: parent, target: repository.head, files, patch },
  "git.stashes": [{ ref: "stash@{0}", sha: parent, subject: "用户搁置内容" }],
  "git.history": [
    {
      runId: "qa-run",
      sessionId: "qa-session",
      agent: "示例 Agent",
      status: "succeeded",
      finishedAt: date,
      before: parent,
      after: repository.head,
    },
  ],
  "git.forge.association": null,
  "git.forge.connections": [],
  "git.forge.status": { provider: "github", host: "github.com", connected: false },
  "git.forge.pull_requests": pageOf([requestItem]),
  "git.forge.pull_request": requestItem,
  "git.forge.pull_request_checks": pageOf([
    { id: "c1", name: "Build", status: "completed", conclusion: "success" },
  ]),
  "git.forge.pull_request_comments": pageOf([
    { id: "comment", author: "示例作者", body: "用户评论", kind: "discussion", createdAt: date },
  ]),
  "git.forge.pull_request_files": pageOf(files),
  "git.forge.write_history": [],
};

const server = createServer((request, response) => {
  if (request.url === "/plugin.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(bundle);
    return;
  }
  const locale = request.url.startsWith("/en") ? "en" : "zh-CN";
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    `<!doctype html><html lang="${locale}" data-lumo-plugin><head><meta charset="utf-8"><style>${themeCss}</style></head><body>${panel}<script src="/plugin.js"></script></body></html>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const copy = {
  "zh-CN": {
    nav: "代码托管视图",
    views: ["工作区", "提交图", "比较", "分支与 Stash", "合并请求", "Agent 历史"],
    headings: [/本地变更/, "提交图", "比较引用", "分支管理", "远程合并请求", "Agent 历史"],
    push: "推送当前分支",
    cancel: "取消",
    message: "提交说明",
    openMessage: "填写提交说明",
    commitTitle: "提交已暂存的变更",
    backToFiles: "变更文件",
    local: "本地",
  },
  en: {
    nav: "Git workspace views",
    views: [
      "Workspace",
      "Commit graph",
      "Compare",
      "Branches and stash",
      "Merge requests",
      "Agent history",
    ],
    headings: [
      /Local changes/,
      "Commit graph",
      "Refs to compare",
      "Manage branches",
      "Remote merge requests",
      "Agent history",
    ],
    push: "Push current branch",
    cancel: "Cancel",
    message: "Commit message",
    openMessage: "Enter a commit message",
    commitTitle: "Commit staged changes",
    backToFiles: "Changed files",
    local: "Local",
  },
};
const views = ["worktree", "graph", "compare", "branches", "hosting", "history"];
const widths = [1120, 768, 420, 360];
const themes = ["light", "dark"];
const engine = process.env.LUMO_GIT_LANGUAGE_BROWSER === "webkit" ? "webkit" : "chromium";
const { chromium, webkit } = process.env.LUMO_QA_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
  : await import("playwright");
const captures = [];

async function switchLanguage(page, locale) {
  await page.evaluate((nextLocale) => {
    document.documentElement.lang = nextLocale;
    window.dispatchEvent(new Event("lumo:language-change"));
  }, locale);
}

async function capture(page, locale, theme, width, view) {
  await page.mouse.move(0, 0);
  await page.evaluate(
    () =>
      new Promise((done) => {
        const timer = setTimeout(done, 100);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer);
            done();
          }),
        );
      }),
  );
  const name = `${locale}-${theme}-${view}-${width}`;
  const overflow = await page.evaluate(() => {
    if (document.documentElement.scrollWidth > innerWidth) return ["document"];
    const clippedNav = Array.from(document.querySelectorAll(".git-navigation, .forge-view-tabs"))
      .flatMap((nav) => {
        const bounds = nav.getBoundingClientRect();
        return Array.from(nav.querySelectorAll("button")).filter((button) => {
          const rect = button.getBoundingClientRect();
          return rect.right > bounds.right + 1 || rect.bottom > bounds.bottom + 1;
        });
      })
      .map((button) => button.textContent.trim());
    const clippedGraph = Array.from(document.querySelectorAll(".git-graph-columns > span"))
      .filter((label) => label.clientWidth && label.scrollWidth > label.clientWidth + 1)
      .map((label) => label.textContent.trim());
    return [...clippedNav, ...clippedGraph];
  });
  await page.screenshot({ path: resolve(output, `${name}.png`), animations: "disabled" });
  assert.deepEqual(overflow, [], `Horizontal overflow: ${name}`);
  captures.push(name);
}

async function openView(page, lang, index) {
  const nav = page.getByRole("navigation", { name: lang.nav, exact: true });
  const button = nav.getByRole("button", { name: lang.views[index], exact: true });
  await button.click();
  assert.equal(await button.getAttribute("aria-current"), "page");
  await page.getByRole("heading", { name: lang.headings[index], exact: true }).waitFor();
}

let browser;
try {
  browser =
    engine === "webkit"
      ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: "chrome", headless: true });
  for (const locale of Object.keys(copy)) {
    const page = await browser.newPage({ viewport: { width: 1120, height: 850 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((responses) => {
      window.__gitCalls = [];
      window.lumo = {
        on: () => () => {},
        invoke: async (method) => {
          window.__gitCalls.push(method);
          if (!(method in responses)) throw Error(`Unexpected test bridge call: ${method}`);
          return responses[method];
        },
      };
    }, responses);
    await page.goto(`http://127.0.0.1:${server.address().port}/${locale}`);
    const lang = copy[locale];
    const otherLocale = locale === "en" ? "zh-CN" : "en";
    const other = copy[otherLocale];
    const draft = "未提交的用户输入";
    try {
      await page.getByRole("navigation", { name: lang.nav, exact: true }).waitFor();
    } catch (error) {
      const documentLanguage = await page.locator("html").getAttribute("lang");
      const navigation = await page
        .locator("nav")
        .first()
        .getAttribute("aria-label", { timeout: 1000 })
        .catch(() => null);
      throw Error(
        `Opening ${locale} produced lang=${documentLanguage}, nav=${navigation}, page errors=${JSON.stringify(errors)}`,
        { cause: error },
      );
    }
    await page.getByRole("textbox", { name: lang.message, exact: true }).fill(draft);
    await page.getByRole("button", { name: lang.push, exact: true }).click();
    await page.getByRole("dialog", { name: lang.push, exact: true }).waitFor();
    await switchLanguage(page, otherLocale);
    const confirm = page.getByRole("dialog", { name: other.push, exact: true });
    await confirm.waitFor();
    await confirm.getByText(`${branch} → origin/${branch}`, { exact: true }).waitFor();
    await confirm.getByRole("button", { name: other.cancel, exact: true }).click();
    assert.equal(
      await page.getByRole("textbox", { name: other.message, exact: true }).inputValue(),
      draft,
    );
    await switchLanguage(page, locale);
    await page.getByRole("navigation", { name: lang.nav, exact: true }).waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: lang.message, exact: true }).inputValue(),
      draft,
    );
    await page.getByText(repository.name, { exact: true }).first().waitFor();
    for (const theme of themes) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 850 });
        for (const [index, view] of views.entries()) {
          await openView(page, lang, index);
          if (view === "worktree") {
            if (width <= 720) {
              await page.getByRole("button", { name: file, exact: true }).click();
            }
            await page.getByText("+用户修改", { exact: true }).waitFor();
            await capture(page, locale, theme, width, view);
            if (width <= 720) {
              await page.getByRole("button", { name: lang.backToFiles, exact: true }).click();
              await page.getByRole("button", { name: lang.openMessage, exact: true }).click();
              await page.getByRole("dialog", { name: lang.commitTitle, exact: true }).waitFor();
              assert.equal(
                await page.getByRole("textbox", { name: lang.message, exact: true }).inputValue(),
                draft,
              );
              await capture(page, locale, theme, width, "commit-dialog");
              await page.keyboard.press("Escape");
            }
          } else if (view === "graph") {
            const back = page.locator(".git-graph-details .git-compact-back");
            if (await back.isVisible()) await back.click();
            if (width <= 720) await capture(page, locale, theme, width, "graph-list");
            await page.locator(".git-commit-row").filter({ hasText: commit.subject }).click();
            await page.getByRole("heading", { name: commit.subject, exact: true }).waitFor();
            await capture(page, locale, theme, width, view);
          } else if (view === "compare") {
            await page
              .locator(".git-compare-results")
              .getByText("本地化.ts", { exact: true })
              .first()
              .waitFor();
            await capture(page, locale, theme, width, view);
          } else if (view === "branches") {
            const back = page.locator(".git-branch-detail .git-compact-back");
            if (await back.isVisible()) await back.click();
            await page.getByRole("button", { name: lang.local, exact: true }).click();
            await page.locator(".git-branch-item").filter({ hasText: branch }).click();
            await page
              .locator(".git-branch-detail")
              .getByRole("heading", { name: new RegExp(branch) })
              .waitFor();
            await capture(page, locale, theme, width, view);
            if (await back.isVisible()) await back.click();
            await page.getByRole("button", { name: "Stash", exact: true }).click();
            await page
              .locator(".git-branch-item")
              .filter({ hasText: responses["git.stashes"][0].subject })
              .click();
            await capture(page, locale, theme, width, "stash");
          } else if (view === "hosting") {
            await page
              .locator(".forge-request-item")
              .filter({ hasText: requestItem.title })
              .click();
            await page.getByText(requestItem.body, { exact: true }).waitFor();
            await capture(page, locale, theme, width, view);
            const checks = page.locator("#forge-tab-checks");
            await page.locator("#forge-tab-overview").press("ArrowRight");
            assert.equal(await checks.getAttribute("aria-selected"), "true");
            await page.getByText("Build", { exact: true }).waitFor();
            if (width <= 420) {
              await page.locator("#forge-tab-comments").click();
              await page.getByText("用户评论", { exact: true }).waitFor();
              await page.locator("#forge-tab-files").click();
              await page.getByRole("button", { name: file, exact: true }).click();
              await page.getByText("+用户修改", { exact: true }).waitFor();
              await capture(page, locale, theme, width, "hosting-diff");
            }
          } else if (view === "history") {
            await page.locator(".git-activity-row").filter({ hasText: "示例 Agent" }).click();
            await page.getByRole("heading", { name: "示例 Agent", exact: true }).waitFor();
            await capture(page, locale, theme, width, view);
          }
        }
      }
    }
    const calls = await page.evaluate(() => window.__gitCalls);
    assert.equal(
      calls.some((method) => /(?:\.write$|\.forge\.write$)/.test(method)),
      false,
    );
    assert.deepEqual(
      calls.filter((method) => !(method in responses)),
      [],
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        engine,
        version: browser.version(),
        locales: Object.keys(copy),
        widths,
        themes,
        views,
        captures,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Git workspace language UI verified: ${captures.length} captures at ${output}`);
} finally {
  await browser?.close();
  server.close();
}
