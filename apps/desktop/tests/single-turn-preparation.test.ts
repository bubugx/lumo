import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { zstdCompressSync } from "node:zlib";
import { createHubRuntime } from "../src/lib/hub-runtime";
import { LUMO_MENTION, lumoGuideInstructions } from "../src/lib/lumo-guide";
import { decodePagedSnapshot, pendingBlocks } from "../src/lib/snapshot-pages";
import type { Hub } from "../src/lib/hub-types";
import type { SingleTurnPreparation } from "@lumo/protocol/native-wire";
const bridge = vi.hoisted(() => ({ id: 0, native: false, call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  get desktop() {
    return bridge.native;
  },
  call: bridge.call,
  uid: () => ["run-new", "assistant-new"][bridge.id++],
  errorText: String,
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn() }));
const fixtureUrl = new URL(
  "../../../packages/protocol/fixtures/single-turn-preparation-v1.json",
  import.meta.url,
);
type Sample = {
  name: string;
  input: SingleTurnPreparation;
  expected?: unknown;
};
const message = (id: string, role: string, text: string, extra = {}) => ({
  id,
  role,
  name: role === "user" ? "用户" : "Codex",
  blocks: [{ id: id + "-text", type: "text", text }],
  time: 1,
  ...extra,
});
function seeds(): Sample[] {
  const agent = (id: string, protocol: string) => ({
    id,
    protocol,
    name: id,
    command: id,
    args: [],
    env: {},
    color: "#fff",
    description: "UI metadata",
  });
  const config = {
    agents: [agent("codex", "codex"), agent("claude", "claude"), agent("cursor", "acp")],
    profiles: [
      {
        id: "model",
        name: "本地模型",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "fixture",
        hasKey: true,
      },
    ],
    providerInstances: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        agentId: "codex",
        name: "工作账号",
        createdAt: 1,
      },
    ],
    roles: [{ id: "reviewer", name: "审查者" }],
    workspaces: [{ id: "project", name: "项目", path: "/fixture/project" }],
    resources: [],
    libraryRoot: "/fixture/library",
  };
  const input = {
    configuration: config,
    session: {
      id: "thread",
      workspaceId: "project",
      mode: "single",
      name: "会话",
      messages: [message("u1", "user", "修复界面 API 并测试")],
      nativeIds: {},
      created: 1,
    },
    agentId: "codex",
    profileId: "",
    cwd: "/fixture/project",
    runId: "run-new",
    assistantId: "assistant-new",
    time: 1794130000000,
    retry: false,
    queued: false,
  } as SingleTurnPreparation;
  const make = (name: string, change: (v: any) => void = () => {}) => {
    const v = structuredClone(input);
    change(v);
    return { name, input: v };
  };
  const resource = (id: string, kind: string, path: string, content: string, enabled = true) => ({
    id,
    name: id,
    kind,
    path,
    content,
    enabled,
  });
  return [
    make("cold-native"),
    make("stable-resource-prefix", (v) => {
      v.session.titleStatus = "pending";
      const user = v.session.messages[0];
      user.blocks[0].text = "总结下列材料";
      user.blocks.push({
        id: "reference",
        type: "text",
        text: "引用：安装 Skill 并修复界面",
        textReference: { sessionId: "thread" },
      });
      user.mentionIds = ["resource:chosen"];
      v.configuration.resources = [
        resource("global1", "rule", "/fixture/library/first.md", "  保留缩进"),
        resource("global2", "rule", "/fixture/library/second.md", "全局规则"),
        resource("global3", "rule", "/fixture/library/copy.md", "全局规则\n\n"),
        resource("local", "rule", "/fixture/project/local.md", "全局规则"),
        resource(
          "ui",
          "rule",
          "/fixture/project/ui.md",
          "---\nlumoRuleMode: scenario\nlumoRuleScenes: [ui]\n---\n只在界面任务中使用",
        ),
        resource("zeta", "skill", "/fixture/library/zeta/SKILL.md", "不展开"),
        resource("alpha", "skill", "/fixture/library/alpha/SKILL.md", "不展开"),
        resource("chosen", "skill", "/fixture/library/chosen/SKILL.md", "显式技能"),
        resource("empty", "skill", "/fixture/library/custom/SKILL.md", ""),
      ];
    }),
    make("resume-history-boundary", (v) => {
      v.session.nativeIds = { "codex///model:gpt-fixture/full": "native-old" };
      v.session.nativeModel = "gpt-fixture";
      v.session.reasoningEffort = "high";
      v.session.permissionMode = "full";
      v.session.messages.unshift(
        message("prior", "assistant", "先前结果", {
          runId: "old",
          status: "completed",
        }),
      );
    }),
    make("custom-profile", (v) => {
      v.agentId = "claude";
      v.profileId = "model";
      v.session.nativeModel = "ignored";
      v.session.permissionMode = "ask";
    }),
    make("account-isolation", (v) => {
      v.session.providerInstanceId = config.providerInstances[0].id;
      v.session.nativeIds = {
        ["codex/instance:" + config.providerInstances[0].id + "//"]: "work-native",
      };
    }),
    make("retry-clears-native", (v) => {
      v.retry = true;
      v.session.nativeIds = { "codex//": "must-not-resume" };
    }),
    make("queued-turn", (v) => {
      v.queued = true;
      v.session.messages.unshift(
        message("previous", "assistant", "完成", {
          status: "completed",
          runId: "previous-run",
        }),
      );
    }),
    make("file-and-directory", (v) => {
      v.configuration.workspaces[0].filePath = "/fixture/project/index.ts";
      v.session.messages[0].mentionIds = ["directory:/fixture/project/src", "reviewer"];
    }),
    make("rules-skills-knowledge-mcp", (v) => {
      v.configuration.resources = [
        resource(
          "always",
          "rule",
          "/fixture/project/RULE.md",
          "---\nlumoRuleMode: always\n---\n\n  \n保持风格\n\n",
        ),
        resource(
          "coding",
          "rule",
          "/fixture/library/code.md",
          "---\nlumoRuleMode: scenario\nlumoRuleScenes: [coding]\n---\n先测试",
        ),
        resource(
          "manual",
          "rule",
          "/fixture/library/manual.md",
          "---\nlumoRuleMode: manual\n---\n不应出现",
        ),
        resource("skill", "skill", "/fixture/library/design/SKILL.md", "按需全文"),
        resource("knowledge", "knowledge", "/fixture/library/知识库", "不能直接注入"),
        resource(
          "mcp",
          "mcp",
          "/fixture/project/mcp.json",
          '{"mcpServers":{"zeta":{"command":"fixture"},"alpha":{"url":"http://127.0.0.1:3210"}}}',
        ),
        resource("outside", "rule", "/other/secret.md", "不能注入"),
        resource("prefix", "rule", "/fixture/project-other/no.md", "不能注入"),
        resource("empty", "rule", "/fixture/project/empty.md", " \r\n\t\n"),
      ];
    }),
    make("explicit-disabled-context", (v) => {
      v.session.messages[0].contextIds = ["manual", "skill"];
      v.session.messages[0].mentionIds = ["resource:map"];
      v.configuration.resources = [
        resource(
          "manual",
          "rule",
          "/fixture/project/manual.md",
          "---\nlumoRuleMode: manual\n---\n显式规则",
          false,
        ),
        resource("skill", "skill", "/fixture/library/test/SKILL.md", "显式技能", false),
        resource("map", "map", "/fixture/project/MAP.md", "项目地图", false),
      ];
    }),
    make("scenario-no-match", (v) => {
      v.session.messages[0].blocks[0].text = "聊天 weather";
      v.configuration.resources = [
        resource(
          "rule",
          "rule",
          "/fixture/project/rule.md",
          "---\nlumoRuleMode: scenario\nlumoRuleScenes: [ui]\nlumoRuleKeywords: 自定义词\n---\n仅匹配时加载",
        ),
      ];
    }),
    make("history-segments-and-context", (v) => {
      v.session.messages.unshift(
        message("system", "system", "不传系统历史"),
        message("a1", "assistant", '结果\n<lumo-team>{"state":"complete"}</lumo-team>', {
          teamRunId: "team-old",
          runId: "done",
          status: "completed",
        }),
        message("a2", "assistant", "旧分段", {
          runId: "busy",
          segmentClosed: true,
          status: "completed",
        }),
        message("a3", "assistant", "正在执行", {
          runId: "busy",
          status: "thinking",
        }),
        message("a4", "assistant", "失败", { runId: "error", status: "error" }),
      );
    }),
    make("attachment-last-value", (v) => {
      const a = {
        id: "image",
        name: "截图.png",
        path: "/fixture/project/a.png",
        mime: "image/png",
        size: 10,
      };
      v.session.messages[0].attachments = [a, { ...a, name: "最新截图.png", size: 11 }];
    }),
    make("command-expansion", (v) => {
      v.session.messages[0].blocks[0].text = "/inspect src 安全";
      v.session.messages[0].commands = [
        {
          id: "cmd",
          name: "inspect",
          description: "检查",
          prompt: "---\ndescription: inspect\n---\n检查 $1：$ARGUMENTS",
        },
      ];
    }),
    make("claude-native-slash", (v) => {
      v.agentId = "claude";
      v.session.messages[0].blocks[0].text = "/compact";
    }),
    make("codex-review", (v) => {
      v.session.messages[0].blocks[0].text = "/review current changes";
    }),
    make("acp-native-model", (v) => {
      v.agentId = "cursor";
      v.session.nativeModel = "auto";
    }),
  ];
}
function normalize(plan: any) {
  const value = JSON.parse(JSON.stringify(plan));
  const request = value.request;
  request.projectFile ??= null;
  for (const key of ["color", "description", "avatar"]) delete request.agent[key];
  request.mcpServers.sort((a: any, b: any) => a.name.localeCompare(b.name, "en"));
  return value;
}
async function legacy(input: SingleTurnPreparation) {
  bridge.id = 0;
  const logical = input.session as any;
  const stored = input.queued ? { ...logical, messages: logical.messages.slice(0, -1) } : logical;
  const hub = {
    ...(input.configuration as object),
    sessions: [stored],
    detections: [{ id: input.agentId, installed: true }],
    update: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
  } as unknown as Hub;
  const runtime = createHubRuntime(() => hub);
  if (input.retry) runtime.retryTurns.set("thread", "u1");
  vi.spyOn(Date, "now").mockReturnValue(input.time);
  const prepared = await runtime.prepareMember(
    "thread",
    input.agentId,
    input.profileId,
    undefined,
    undefined,
    false,
    input.queued ? (input.session as any).messages.at(-1) : undefined,
  );
  return normalize({
    request: prepared.request,
    assistant: prepared.message,
    resumePrompt: prepared.resumePrompt,
    contextRuns: prepared.contextRuns,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  bridge.native = false;
  bridge.call.mockReset();
});

it("shares the same visible history when renderer preparation changes from a role to the default Agent", async () => {
  const input = seeds()[0].input as any;
  input.session.nativeIds = { "codex//": "stale-default" };
  input.session.messages.unshift(
    message("role-user", "user", "核对需求进度", { mentionIds: ["reviewer"] }),
    message("role-result", "assistant", "需求 A-7319 已同步为待开发", {
      name: "需求专家",
      roleId: "reviewer",
      nativeKey: "codex//reviewer",
      status: "completed",
      runId: "reviewer-run",
    }),
  );
  input.session.messages.at(-1).blocks[0].text = "刚才那条是什么状态？";
  const switched = await legacy(input);
  expect(switched.request.resumeId).toBeNull();
  expect(switched.request.prompt).toContain("需求专家: 需求 A-7319 已同步为待开发");
  expect(switched.assistant.roleId).toBeUndefined();
  expect(switched.assistant.nativeKey).toBe("/role-history-v1/codex//");

  input.session.messages.splice(
    2,
    0,
    message("default-result", "assistant", "已核对", {
      nativeKey: switched.assistant.nativeKey,
      status: "completed",
    }),
  );
  input.session.nativeIds[switched.assistant.nativeKey] = "refreshed-default";
  const resumed = await legacy(input);
  expect(resumed.request.resumeId).toBe("refreshed-default");
  expect(resumed.request.prompt).toBe("刚才那条是什么状态？");

  input.session.execution = { kind: "goal", status: "complete" };
  input.session.messages.splice(2, 1);
  const afterGoal = await legacy(input);
  expect(afterGoal.request.resumeId).toBeNull();
  expect(afterGoal.request.prompt).toContain("需求 A-7319 已同步为待开发");
});

describe("versioned native / renderer single-turn preparation parity", () => {
  it("isolates managed project resources from other projects below the same global data root", async () => {
    const input = seeds()[0].input as any;
    input.configuration.libraryRoot = "/data";
    Object.assign(input.configuration.workspaces[0], {
      roots: [{ id: "web", name: "Web", path: "/fixture/project" }],
      homePath: "/data/projects/p",
    });
    input.configuration.workspaces.push({
      id: "other",
      name: "其他",
      path: "/other",
      roots: [],
      homePath: "/data/projects/q",
    });
    input.configuration.resources = [
      {
        id: "own",
        kind: "rule",
        name: "本项目",
        path: "/data/projects/p/.lumo/rules/own.md",
        enabled: true,
        content: "OWN_PROJECT_RULE",
      },
      {
        id: "other",
        kind: "rule",
        name: "其他项目",
        path: "/data/projects/q/.lumo/rules/other.md",
        enabled: true,
        content: "OTHER_PROJECT_PRIVATE_RULE",
      },
      {
        id: "global",
        kind: "rule",
        name: "共享",
        path: "/data/rules/global.md",
        enabled: true,
        content: "GLOBAL_RULE",
      },
    ];
    const { instructions } = (await legacy(input)).request;
    expect(instructions).toContain("OWN_PROJECT_RULE");
    expect(instructions).toContain("GLOBAL_RULE");
    expect(instructions).not.toContain("OTHER_PROJECT_PRIVATE_RULE");
  });
  it("refreshes ordinary conversation directories after project edits and preserves task execution scope", async () => {
    const input = seeds()[0].input as any;
    const roots = [{ id: "new", name: "API", path: "/fixture/new-api" }];
    Object.assign(input.configuration.workspaces[0], { roots, path: roots[0].path, revision: 2 });
    Object.assign(input.session, {
      directory: "/fixture/old-web",
      projectDirectories: [{ id: "old", name: "Web", path: "/fixture/old-web" }],
      projectRevision: 1,
      nativeIds: { "codex//": "old-native" },
    });
    const ordinary = await legacy(input);
    expect(ordinary.request.cwd).toBe("/fixture/new-api");
    expect(ordinary.request.resumeId).toBeNull();
    input.session.inboxId = "task";
    const task = await legacy(input);
    expect(task.request.cwd).toBe("/fixture/old-web");
    expect(task.request.resumeId).toBe("old-native");
    expect(task.request.additionalDirectories).not.toContain("/fixture/new-api");
  });
  it("passes custom provider reasoning depth into the execution request", async () => {
    const input = seeds()[0].input as any;
    input.profileId = "model";
    input.session.profileId = "model";
    input.session.reasoningEffort = "high";
    const plan = await legacy(input);
    expect(plan.request.profile.id).toBe("model");
    expect(plan.request.reasoningEffort).toBe("high");
  });
  it.each([
    ["Review padding rules", false],
    ["请解释这条 CSS 规则中的 !important", false],
    ["Fix an address validation rule", false],
    ["请ADD这些 rules", true],
    ["Importing skills", true],
    ["Reinstall the Skill globally", true],
    ["Reimport rules", true],
    ["Please finish installation of this Skill", true],
    ["Please complete migration of these MCP servers", true],
    ["Add a ruler to the canvas", false],
    ["Add an unskilled character", false],
    ["创建一个 MCP 配置", true],
  ])("matches resource actions in %s", async (text, expected) => {
    const input = seeds()[0].input;
    (input.session as any).messages[0].blocks[0].text = text;
    expect((await legacy(input)).request.resourceInstallation).toBe(expected);
  });
  it("stabilizes discovery across turns without turning quoted data into instructions", async () => {
    const input = seeds().find((s) => s.name === "stable-resource-prefix")!.input as any;
    const first = (await legacy(input)).request;
    expect(first.requestTitle).toBe(true);
    expect(first.resourceInstallation).toBe(false);
    expect(first.prompt).toContain("引用：安装 Skill 并修复界面");
    expect(first.instructions).not.toMatch(/不展开|只在界面任务中使用|lumo-title/);
    expect(first.instructions).toContain(
      "## 用户规则\n\n  保留缩进\n\n全局规则\n\n## 项目规则\n\n全局规则",
    );
    expect(first.instructions.match(/chosen\/SKILL.md/g)).toHaveLength(1);
    expect(first.instructions).toContain(
      '"/fixture/library/<名称>/SKILL.md" 名称列表 ["alpha","zeta"]',
    );
    expect(first.instructions).toContain('"/fixture/library/custom/SKILL.md"');
    input.session.titleStatus = "generated";
    input.session.nativeIds = { "codex//": "native" };
    input.session.messages[0].blocks = [{ id: "current", type: "text", text: "更新项目的 Skill" }];
    const resources = input.configuration.resources;
    resources.push(...resources.splice(5, 2).reverse());
    const second = (await legacy(input)).request;
    expect(second.requestTitle).toBeUndefined();
    expect(second.resourceInstallation).toBe(true);
    expect(second.instructions).toBe(first.instructions);
    expect(second.prompt).toBe("更新项目的 Skill");
    input.session.messages[0].mentionIds.push("requirement:brief");
    const scoped = (await legacy(input)).request;
    expect(scoped.instructions.startsWith(second.instructions + "\n\n## 引用的需求文档")).toBe(
      true,
    );
    input.session.messages[0].blocks[0].text = "修复界面";
    expect((await legacy(input)).request.instructions).toContain("只在界面任务中使用");
  });
  it("keeps the full objective, reference and protocol once in goal and loop turns", async () => {
    for (const kind of ["goal", "loop"]) {
      const input = seeds()[0].input as any;
      const objective = "OBJECTIVE_MARKER".repeat(2200);
      input.session.execution = { kind, status: "active", iterations: 0, objective };
      const user = input.session.messages[0];
      user.blocks[0].text = "/" + kind + " " + objective;
      user.blocks.push({
        id: "quoted",
        type: "text",
        text: "REFERENCE_DATA",
        textReference: { sessionId: "thread" },
      });
      input.session.messages.unshift(message("prior", "assistant", "PREVIOUS_RESULT"));
      const first = (await legacy(input)).request;
      expect(first.prompt.split(objective)).toHaveLength(2);
      expect(first.prompt).toContain("PREVIOUS_RESULT");
      expect(first.prompt.match(/REFERENCE_DATA/g)).toHaveLength(1);
      expect(first.instructions).not.toContain("OBJECTIVE_MARKER");
      const control = kind === "goal" ? "<lumo-goal>complete" : "不要在 CLI 内再次创建";
      expect(first.instructions).toContain(control);
      expect(first.prompt).not.toContain(control);
      input.session.execution.iterations = 1;
      input.session.nativeIds = { "codex//": "native" };
      const second = (await legacy(input)).request;
      expect(second.instructions).toBe(first.instructions);
      expect(second.prompt).not.toContain("PREVIOUS_RESULT");
      expect(second.prompt).toContain(objective);
    }
  });
  it("preserves explicit requests and scope ahead of optional discovery under the limit", async () => {
    const input = seeds().find((s) => s.name === "stable-resource-prefix")!.input as any;
    input.session.messages[0].mentionIds.push("requirement:brief", "resource:empty");
    input.configuration.resources.push({
      id: "huge",
      kind: "skill",
      name: "other",
      path: "/fixture/library/" + "a".repeat(100_000) + "/SKILL.md",
      content: "",
      enabled: true,
    });
    const { instructions } = (await legacy(input)).request;
    expect(instructions).toContain("文档 ID：brief");
    expect(instructions).toContain("显式技能");
    expect(instructions).toContain('## 已选 Skill "empty" → "/fixture/library/custom/SKILL.md"');
    expect(instructions).not.toContain("可用 Skills");
    input.configuration.resources.find((r: any) => r.id === "chosen").content = "😀".repeat(60_000);
    const oversized = (await legacy(input)).request;
    expect(oversized.instructions).toContain("文档 ID：brief");
    expect(oversized.instructions).toContain(
      '## 已选 Skill "empty" → "/fixture/library/custom/SKILL.md"',
    );
    expect(oversized.instructions.length).toBeLessThanOrEqual(100_000);
    expect(oversized.instructions).not.toMatch(/[\uD800-\uDBFF]$/);
  });
  it("adds the shared Lumo concierge policy to the selected turn without changing user text", async () => {
    const sample = seeds()[0];
    const user = (sample.input.session as any).messages[0];
    user.mentionIds = [LUMO_MENTION];
    const selected = (await legacy(sample.input)) as any;
    expect(selected.request.instructions).toContain(lumoGuideInstructions([LUMO_MENTION]));
    expect(selected.request.prompt).not.toContain("## @lumo 统一管家");
    user.mentionIds = [];
    const ordinary = (await legacy(sample.input)) as any;
    expect(ordinary.request.instructions).not.toContain("## @lumo 统一管家");
  });
  it("does not replay retained history for resumed project commands, while cold starts and retries keep it", async () => {
    for (const [resumed, retry] of [
      [true, false],
      [false, false],
      [true, true],
    ]) {
      const sample = seeds().find((sample) => sample.name === "command-expansion")!;
      const input = sample.input as any;
      input.session.messages.unshift(
        message("prior-user", "user", "HISTORY_MARKER"),
        message("prior-answer", "assistant", "Prior result", { status: "completed" }),
      );
      input.session.messages.at(-1).blocks.push({
        id: "reference",
        type: "text",
        text: "REFERENCED_ACCEPTANCE",
        textReference: { title: "Reference" },
      });
      input.session.nativeIds = resumed ? { "codex//": "native-thread" } : {};
      input.retry = retry;
      const plan = (await legacy(input)) as any;
      expect(plan.request.prompt.includes("HISTORY_MARKER")).toBe(!resumed || retry);
      expect(plan.request.prompt).toContain("检查 src：src 安全");
      expect(plan.request.prompt.match(/REFERENCED_ACCEPTANCE/g)).toHaveLength(1);
      expect(plan.resumePrompt).toContain("REFERENCED_ACCEPTANCE");
    }
  });
  it("keeps production context, model, identity and message boundaries aligned", async () => {
    if (process.env.UPDATE_SINGLE_TURN_FIXTURES === "1") {
      const samples = seeds();
      // Queue preparation appends a pending user: keep it out of stored history.
      for (const sample of samples) sample.expected = await legacy(sample.input);
      writeFileSync(
        fixtureUrl,
        JSON.stringify(
          {
            version: 1,
            source: "production createHubRuntime.prepareMember legacy strategy",
            samples,
          },
          null,
          2,
        ) + "\n",
      );
    }
    const fixture = JSON.parse(readFileSync(fixtureUrl, "utf8"));
    expect(fixture.version).toBe(1);
    for (const sample of fixture.samples) {
      const plan = await legacy(sample.input);
      expect(plan, sample.name).toEqual(sample.expected);
      expect(plan.request.instructions, sample.name).not.toMatch(/\n{3,}|\n$/);
      if (sample.name === "rules-skills-knowledge-mcp") {
        expect(plan.request.instructions).toContain(
          "## 项目规则\n\n保持风格\n\n## 用户规则\n\n先测试",
        );
        expect(plan.request.instructions).not.toMatch(/RULE\.md|code\.md|empty\.md|lumo_knowledge/);
        expect(plan.request.instructions).toContain("tools_read 调用 knowledge_search");
      }
    }
  });
  it("routes the native queue through trusted preparation without adding its user to stored history", async () => {
    const sample = JSON.parse(readFileSync(fixtureUrl, "utf8")).samples.find(
      (s: Sample) => s.name === "queued-turn",
    );
    bridge.native = true;
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    bridge.call.mockResolvedValue(sample.expected);
    const plan = await legacy(sample.input);
    expect(plan).toEqual(sample.expected);
    expect(bridge.call).toHaveBeenCalledOnce();
    expect(bridge.call.mock.calls[0][0]).toBe("host_prepare_single");
    expect(bridge.call.mock.calls[0][1].input).toEqual(sample.input);
  });
  it("routes heavy histories through binary native preparation with the live user boundary", async () => {
    for (const queued of [false, true]) {
      const samples = JSON.parse(readFileSync(fixtureUrl, "utf8")).samples;
      const sample = structuredClone(
        queued ? samples.find((s: Sample) => s.name === "queued-turn") : samples[0],
      );
      sample.input.session.messages.unshift(
        message("heavy", "assistant", "", {
          blocks: [{ id: "log", type: "tool", text: "x".repeat(3 * 1024 * 1024) }],
        }),
      );
      bridge.native = true;
      vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
      bridge.call.mockReset();
      bridge.call.mockResolvedValue(sample.expected);
      await legacy(sample.input);
      expect(bridge.call).toHaveBeenCalledOnce();
      const [command, args] = bridge.call.mock.calls[0];
      expect(command).toBe("host_prepare_single_fast");
      expect(args.input.session.messages).toEqual(sample.input.session.messages);
      expect(args.input.queued).toBe(queued);
    }
  });
  it("uses binary native preparation without opening older compressed messages", async () => {
    const sample = JSON.parse(readFileSync(fixtureUrl, "utf8")).samples[0];
    const { blocks, ...oldMessage } = message("old", "assistant", "历史");
    const raw = Buffer.from(JSON.stringify(blocks));
    const compressed = zstdCompressSync(raw);
    const session = {
      ...sample.input.session,
      messages: [oldMessage, ...sample.input.session.messages],
    };
    const header = Buffer.from(
      JSON.stringify([
        { version: 1, _historyBase: "a".repeat(64), sessions: [session] },
        [[0, 0, [[compressed.length, raw.length, 1]], [2], 2]],
      ]),
    );
    const prefix = Buffer.alloc(8);
    prefix.write("LWP1");
    prefix.writeUInt32LE(header.length, 4);
    sample.input.session = decodePagedSnapshot(
      Uint8Array.from(Buffer.concat([prefix, header, compressed])).buffer,
    ).sessions[0];
    const old = sample.input.session.messages[0];
    bridge.native = true;
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    bridge.call.mockResolvedValue(sample.expected);
    await legacy(sample.input);
    const [command, args] = bridge.call.mock.calls[0];
    expect(command).toBe("host_prepare_single_fast");
    expect(args.input.session.messages[0]).toBe(old);
    expect(pendingBlocks(old)).toEqual([]);
  });
  it("propagates native validation failure instead of silently using a reduced fallback", async () => {
    const sample = JSON.parse(readFileSync(fixtureUrl, "utf8")).samples[0];
    bridge.native = true;
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    bridge.call.mockRejectedValue(new Error("项目配置已改变"));
    await expect(legacy(sample.input)).rejects.toThrow("项目配置已改变");
    expect(bridge.call).toHaveBeenCalledOnce();
  });
});
