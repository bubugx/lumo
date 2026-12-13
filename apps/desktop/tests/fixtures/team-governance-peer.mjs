// Deterministic local Agent fixture. The host is real; artifacts, tests and
// browser checks below execute for real. This does not benchmark an LLM.
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const root = process.env.LUMO_QA_TEAM_PROJECT,
  logFile = process.env.LUMO_QA_TEAM_LOG;
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n"),
  notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const log = (v) =>
  appendFileSync(logFile, JSON.stringify({ ...v, pid: process.pid, at: Date.now() }) + "\n");
const write = (p, text) => writeFileSync(join(root, p), text),
  read = (p) => readFileSync(join(root, p), "utf8");
const task = (id, roleId, stage, dependsOn = [], access = "write", paths = []) => ({
  id,
  roleId,
  stage,
  title: id,
  instruction: "EXAMPLE_TASK_" + id,
  dependsOn,
  access,
  paths,
});
const output = (path, title, summary = "已写入并核验实际文件") => ({ path, title, summary });
function deck() {
  const files = unzipSync(readFileSync(process.env.LUMO_QA_PPT_TEMPLATE));
  const titles = ["Lumo 团队协作", "角色分工与依赖", "独立验收与交付"];
  for (let i = 0; i < 3; i++) {
    files[`ppt/slides/slide${i + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F7F8FC"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="标题"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="800000"/><a:ext cx="7500000" cy="3500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3200" b="1"><a:solidFill><a:srgbClr val="343553"/></a:solidFill></a:rPr><a:t>${titles[i]}</a:t></a:r></a:p><a:p><a:r><a:rPr lang="zh-CN" sz="2000"/><a:t>资料、设计、整合、复核形成完整执行循环 · ${i + 1}/3</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    if (i)
      files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = files["ppt/slides/_rels/slide1.xml.rels"];
  }
  let xml = strFromU8(files["ppt/presentation.xml"]);
  xml = xml.replace(
    /<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/,
    `<p:sldIdLst>${titles.map((_, i) => `<p:sldId id="${256 + i}" r:id="rIdSlide${i + 1}"/>`).join("")}</p:sldIdLst>`,
  );
  files["ppt/presentation.xml"] = strToU8(xml);
  xml = strFromU8(files["ppt/_rels/presentation.xml.rels"]).replace(
    /<Relationship\b[^>]*Type="[^"]*\/slide"[^>]*\/>/g,
    "",
  );
  xml = xml.replace(
    "</Relationships>",
    titles
      .map(
        (_, i) =>
          `<Relationship Id="rIdSlide${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
      )
      .join("") + "</Relationships>",
  );
  files["ppt/_rels/presentation.xml.rels"] = strToU8(xml);
  xml = strFromU8(files["[Content_Types].xml"]).replace(
    "</Types>",
    [2, 3]
      .map(
        (i) =>
          `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      )
      .join("") + "</Types>",
  );
  files["[Content_Types].xml"] = strToU8(xml);
  write("slides.pptx", zipSync(files));
}
async function browserTest() {
  const server = createServer((req, res) => {
    try {
      const p = new URL(req.url, "http://local").pathname;
      const file = p === "/" ? "index.html" : p.slice(1);
      if (!["index.html", "app.mjs"].includes(file)) throw Error();
      res.setHeader("Content-Type", extname(file) === ".mjs" ? "text/javascript" : "text/html");
      res.end(read(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.getByRole("textbox").fill("测试待办");
    await page.getByRole("button", { name: "添加", exact: true }).click();
    await page.getByText("测试待办", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("测试待办", { exact: true }).waitFor();
    await page.getByRole("checkbox").check();
    assert(await page.getByRole("checkbox").isChecked());
    await page.getByRole("button", { name: "删除", exact: true }).click();
    assert.equal(await page.getByRole("checkbox").count(), 0);
    await page.screenshot({ path: join(root, "browser-test.png") });
    write(
      "test-report.json",
      JSON.stringify({
        passed: true,
        checks: ["新增", "刷新持久化", "完成切换", "删除", "真实 Chrome 页面"],
      }),
    );
  } finally {
    await browser?.close();
    await new Promise((r) => server.close(r));
  }
}
let turn = 0,
  active;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") {
    reply({ capabilities: {} });
    continue;
  }
  if (["account/read", "config/read"].includes(message.method)) {
    reply(message.method === "account/read" ? { account: { planType: "plus" } } : { config: {} });
    continue;
  }
  if (["thread/start", "thread/resume"].includes(message.method)) {
    reply({ thread: { id: "example-thread-" + process.pid } });
    continue;
  }
  if (message.method !== "turn/start") {
    if (message.id != null) reply({});
    continue;
  }
  const prompt = message.params.input.map((i) => i.text || "").join("\n"),
    example = prompt.includes("EXAMPLE:development")
      ? "development"
      : prompt.includes("EXAMPLE:decline")
        ? "decline"
        : "presentation";
  const phase = prompt.match(/你的阶段：([a-z]+)/)?.[1] || "work",
    assigned = prompt.match(/本次要求：([^\n]+)/)?.[1] || "",
    id = assigned.match(/EXAMPLE_TASK_([\w-]+)/)?.[1] || phase;
  active = "turn-" + ++turn;
  reply({ turn: { id: active } });
  notify("turn/started", { turn: { id: active } });
  log({ kind: "start", example, phase, id });
  try {
    let control = { state: "continue", tasks: [], artifacts: [] },
      description = "已执行 " + id;
    if (phase === "plan") {
      if (example === "decline" && !prompt.includes("不同意加入"))
        control = {
          state: "waiting",
          tasks: [],
          interaction: {
            kind: "add_role",
            question: "申请架构师加入团队，可以吗？",
            roleIds: ["role4"],
          },
        };
      else if (example !== "decline" && !prompt.includes("针对团队问题"))
        control = {
          state: "waiting",
          tasks: [],
          interaction: {
            kind: "question",
            question:
              example === "presentation"
                ? "这份介绍 PPT 面向谁，制作几页？"
                : "待办功能的数据保存方式是什么？",
            options:
              example === "presentation"
                ? ["面向新用户，制作三页产品介绍"]
                : ["本地保存，支持新增、完成和删除"],
          },
        };
      else if (example === "development" && !/role4 · @架构师：/.test(prompt))
        control = {
          state: "waiting",
          tasks: [],
          interaction: {
            kind: "add_role",
            question: "需要架构师分析结构并参与技术评审，是否加入？",
            roleIds: ["role4"],
          },
        };
      else if (example === "development" && !/ · @代码审核员：/.test(prompt))
        control = {
          state: "waiting",
          tasks: [],
          interaction: {
            kind: "create_role",
            question: "角色目录中缺少专职代码审核员，是否创建并加入？",
            draft: {
              name: "代码审核员",
              identity:
                "独立审核代码正确性、边界与维护性；提供具体问题和复核证据；不代替开发实现。",
            },
          },
        };
      else {
        const auditor = prompt.match(/([^\n ]+) · @代码审核员：/)?.[1];
        const tasks =
          example === "presentation"
            ? [
                task("research", "role1", "research", [], "write", ["research.md"]),
                task("style", "role2", "design", [], "write", ["style.md"]),
                task("deck", "role0", "integration", ["research", "style"], "write", [
                  "slides.pptx",
                ]),
                task("validate", "role3", "validation", ["deck"], "read"),
              ]
            : example === "development"
              ? [
                  task("requirements", "role0", "requirements", [], "write", ["requirements.md"]),
                  task("design", "role2", "design", ["requirements"], "write", ["design.html"]),
                  task("architecture", "role4", "architecture", ["requirements"], "write", [
                    "architecture.md",
                  ]),
                  task(
                    "tech-arch",
                    "role4",
                    "technical_review",
                    ["design", "architecture"],
                    "read",
                  ),
                  task("tech-dev", "role1", "technical_review", ["design", "architecture"], "read"),
                  task("implement", "role1", "implementation", ["tech-arch", "tech-dev"], "write", [
                    "app.mjs",
                    "index.html",
                  ]),
                  task("test", "role3", "testing", ["implement"], "write", [
                    "test-report.json",
                    "browser-test.png",
                  ]),
                  task("code-review", auditor, "code_review", ["implement"], "read"),
                  task("docs", "role0", "documentation", ["test", "code-review"], "write", [
                    "RUN.md",
                  ]),
                ]
              : [task("answer", "role1", "", [], "read")];
        control = {
          state: "continue",
          tasks,
          workflow: {
            kind: example === "decline" ? "general" : example,
            managerId: "role0",
            reviewerId: "role3",
            reason: "产品经理负责需求与分工，测试工程师独立复核产物",
          },
          requirements: tasks.map((t) => ({
            id: "req-" + t.id,
            description: t.stage || "回答问题",
            taskIds: [t.id],
          })),
        };
      }
    } else if (phase === "coordinate") {
      const proposals = JSON.parse(prompt.match(/成员建议\/待返工：([^\n]+)/)?.[1] || "[]");
      control.tasks = proposals.flatMap((p) => p.suggestedTasks || []);
    } else if (phase === "review") {
      const requirements = JSON.parse(prompt.match(/当前验收清单：([^\n]+)/)?.[1] || "[]"),
        snapshot = prompt.match(/当前复核快照：([a-f0-9]+)/)?.[1];
      let pass = true;
      if (example === "presentation") pass = read("research.md").includes("完整来源");
      if (example === "development") {
        assert(JSON.parse(read("test-report.json")).passed);
        assert(read("RUN.md").includes("启动"));
        assert(read("app.mjs").includes("textContent"));
      }
      control = {
        state: pass ? "complete" : "continue",
        tasks: pass
          ? []
          : [
              task("research-fix", "role1", "research", [], "write", ["research.md"]),
              task("deck-fix", "role0", "integration", ["research-fix"], "write", ["slides.pptx"]),
              task("validate-fix", "role3", "validation", ["deck-fix"], "read"),
            ],
        review: {
          snapshot,
          verdict: pass ? "pass" : "changes_requested",
          evidence: [
            pass ? "已检查真实产物、资料与执行测试" : "资料来源不完整，需要补充并重新生成文稿",
          ],
          checks: requirements.map((r) => ({
            requirementId: r.id,
            passed: pass,
            evidence: pass ? "实际产物与测试已核对" : "需补全来源并复核",
          })),
        },
      };
    } else if (phase === "deliver") {
      description = "已完成全部分工与独立验收，最终产物可直接打开。";
      control.state = "complete";
      control.artifacts =
        example === "presentation"
          ? [output("slides.pptx", "三页产品介绍 PPT")]
          : example === "development"
            ? [
                output("index.html", "待办应用"),
                output("app.mjs", "应用代码"),
                output("RUN.md", "启动与部署文档"),
              ]
            : [];
    } else {
      control.state = "complete";
      if (id.startsWith("research")) {
        write(
          "research.md",
          id.endsWith("fix")
            ? "# 完整来源\n参考本地产品说明 source.md，已核验三项协作能力与边界。\n"
            : "# 资料草稿\n只收集一项能力，尚需补齐来源。\n",
        );
        control.artifacts = [output("research.md", "产品资料与来源")];
        await new Promise((r) => setTimeout(r, 700));
      } else if (id === "style") {
        write("style.md", "# 视觉规范\n浅灰底，深蓝标题，三页叙事：概览、分工、验收。\n");
        control.artifacts = [output("style.md", "PPT 视觉方案")];
        await new Promise((r) => setTimeout(r, 700));
      } else if (id.startsWith("deck")) {
        assert(existsSync(join(root, "research.md")) && existsSync(join(root, "style.md")));
        deck();
        control.artifacts = [output("slides.pptx", "产品介绍演示文稿")];
      } else if (id.startsWith("validate")) {
        const files = unzipSync(readFileSync(join(root, "slides.pptx")));
        assert.equal(
          Object.keys(files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).length,
          3,
        );
        for (let i = 1; i <= 3; i++)
          assert(strFromU8(files[`ppt/slides/slide${i}.xml`]).includes(`${i}/3`));
        description = "已解包核验三页 OOXML、标题与页码";
      } else if (id === "requirements") {
        write("requirements.md", "# 已确认需求\n本地保存待办，新增、完成、删除；刷新保留。\n");
        control.artifacts = [output("requirements.md", "确认后的产品需求")];
      } else if (id === "design") {
        write(
          "design.html",
          '<!doctype html><html lang="zh"><meta charset="utf-8"><style>body{font:16px system-ui;background:#f8f8fc;padding:40px}main{max-width:600px;margin:auto;padding:24px;background:white;border-radius:16px}</style><main><h1>待办清单设计</h1><input placeholder="新增待办"><button>添加</button><p>清晰的单列列表，完成和删除操作靠右</p></main></html>',
        );
        control.artifacts = [output("design.html", "可预览界面设计")];
      } else if (id === "architecture") {
        write(
          "architecture.md",
          "# 架构\n纯函数处理状态；DOM 渲染使用 textContent；localStorage 持久化。\n",
        );
        control.artifacts = [output("architecture.md", "架构方案")];
      } else if (id.startsWith("tech-")) {
        assert(read("architecture.md").includes("textContent"));
        assert(read("design.html").includes("待办"));
        description = "已从架构/开发职责评审设计、状态与持久化方案";
      } else if (id === "implement") {
        write(
          "index.html",
          '<!doctype html><html lang="zh"><meta charset="utf-8"><title>待办清单</title><style>body{font:16px system-ui;background:#f8f8fc;padding:40px}main{max-width:600px;margin:auto;background:white;padding:24px;border-radius:16px}li{display:flex;gap:10px;padding:10px}li span{flex:1}</style><main><h1>待办清单</h1><form><input aria-label="待办内容" required><button>添加</button></form><ul></ul></main><script type="module" src="./app.mjs"></script></html>',
        );
        write(
          "app.mjs",
          `let items=JSON.parse(localStorage.getItem('todos')||'[]');const input=document.querySelector('input'),list=document.querySelector('ul');function render(){list.replaceChildren();for(const item of items){const row=document.createElement('li'),toggle=document.createElement('input'),text=document.createElement('span'),remove=document.createElement('button');toggle.type='checkbox';toggle.checked=item.done;text.textContent=item.text;remove.textContent='删除';toggle.onchange=()=>{item.done=toggle.checked;save()};remove.onclick=()=>{items=items.filter(i=>i!==item);save()};row.append(toggle,text,remove);list.append(row)}}function save(){localStorage.setItem('todos',JSON.stringify(items));render()}document.querySelector('form').onsubmit=e=>{e.preventDefault();const text=input.value.trim();if(!text)return;items.push({text,done:false});input.value='';save()};render();`,
        );
        control.artifacts = [output("app.mjs", "待办逻辑"), output("index.html", "待办界面")];
      } else if (id === "test") {
        await browserTest();
        control.artifacts = [
          output("test-report.json", "真实浏览器测试报告"),
          output("browser-test.png", "浏览器验收截图"),
        ];
      } else if (id === "code-review") {
        assert(!read("app.mjs").includes("innerHTML"));
        assert(read("app.mjs").includes("if(!text)return"));
        description = "审核确认安全文本渲染、空输入拦截和数据持久化";
      } else if (id === "docs") {
        write(
          "RUN.md",
          "# 启动与部署\n用静态 HTTP 服务打开当前目录即可启动，入口为 index.html；部署上传 index.html 和 app.mjs。测试报告见 test-report.json。\n",
        );
        control.artifacts = [output("RUN.md", "启动部署说明")];
      }
    }
    notify("item/agentMessage/delta", {
      itemId: "answer-" + turn,
      turnId: active,
      delta: description + "\n<lumo-team>" + JSON.stringify(control) + "</lumo-team>",
    });
    log({ kind: "done", example, phase, id });
    notify("turn/completed", { turn: { id: active, status: "completed" } });
  } catch (e) {
    log({ kind: "error", example, phase, id, error: String(e) });
    notify("item/agentMessage/delta", {
      itemId: "answer-" + turn,
      turnId: active,
      delta: "真实验收失败：" + e.stack,
    });
    notify("turn/completed", { turn: { id: active, status: "failed" } });
  }
}
