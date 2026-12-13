import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { createHubRuntime } from "../src/lib/hub-runtime";
import { LUMO_MENTION, lumoGuideInstructions } from "../src/lib/lumo-guide";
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
describe("versioned native / renderer single-turn preparation parity", () => {
  it("adds the shared Lumo consultation policy to the selected turn without changing user text", async () => {
    const sample = seeds()[0];
    const user = (sample.input.session as any).messages[0];
    user.mentionIds = [LUMO_MENTION];
    const selected = (await legacy(sample.input)) as any;
    expect(selected.request.instructions).toContain(lumoGuideInstructions([LUMO_MENTION]));
    expect(selected.request.prompt).not.toContain("不代表批准创建");
    user.mentionIds = [];
    const ordinary = (await legacy(sample.input)) as any;
    expect(ordinary.request.instructions).not.toContain("## @lumo 能力指南");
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
      expect(plan.request.prompt).toContain("REFERENCED_ACCEPTANCE");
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
  it("propagates native validation failure instead of silently using a reduced fallback", async () => {
    const sample = JSON.parse(readFileSync(fixtureUrl, "utf8")).samples[0];
    bridge.native = true;
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    bridge.call.mockRejectedValue(new Error("项目配置已改变"));
    await expect(legacy(sample.input)).rejects.toThrow("项目配置已改变");
    expect(bridge.call).toHaveBeenCalledOnce();
  });
});
