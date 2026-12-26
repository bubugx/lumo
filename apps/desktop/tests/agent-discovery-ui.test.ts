// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Conversation } from "../src/components/Conversation";
import { UsageViewer } from "../src/components/UsageViewer";
import { useHub } from "../src/lib/store";
import * as voice from "../src/lib/voice";
import type { Detection, Session } from "../src/lib/types";

const probe = vi.hoisted(() => vi.fn<() => Promise<Detection[]>>());
vi.mock("../src/lib/bridge", async (original) => {
  const bridge = await original<typeof import("../src/lib/bridge")>();
  return {
    ...bridge,
    call: (command: string, args?: Record<string, unknown>) =>
      command === "detect_agents" ? probe() : bridge.call(command, args),
  };
});

const ready: Detection = { id: "codex", installed: true, readiness: "ready" };
const session: Session = {
  id: "discovery-test",
  name: "启动检测",
  workspaceId: "",
  agentId: "codex",
  profileId: "",
  roleIds: [],
  nativeIds: {},
  created: 1,
  mode: "single",
  status: "idle",
  messages: [],
};
const previous = useHub.getState();
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const selector = () => container.querySelector<HTMLButtonElement>('[aria-label="选择 Agent"]')!;
const usage = () => container.querySelector<HTMLButtonElement>('[aria-label="用量统计"]')!;
const quota = () => usage().getAttribute("aria-description");
const accounts = () => document.querySelector('[aria-label="各 Agent 订阅额度"]')?.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  probe.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  useHub.setState(previous, true);
  vi.unstubAllGlobals();
  container.remove();
});

async function render(current?: Session) {
  useHub.setState({
    activeSession: current?.id || "",
    sessions: current ? [current] : [],
    detecting: true,
    detections: [],
  });
  await act(async () =>
    root.render(
      createElement(Fragment, null, createElement(Conversation), createElement(UsageViewer)),
    ),
  );
}

async function detect(result: Detection[] | Error) {
  if (result instanceof Error) probe.mockRejectedValueOnce(result);
  else probe.mockResolvedValueOnce(result);
  await act(async () => useHub.getState().detect());
}

test("a blank workbench can suggest a ready Agent without creating a session", async () => {
  await render();
  expect(selector().textContent).toContain("检测 Agent 中");
  await detect([ready]);
  expect(selector().textContent).toContain("Codex");
  expect(useHub.getState().sessions).toHaveLength(0);
});

test("an unbound session keeps manual selection when a ready Agent appears", async () => {
  await render({ ...session, agentId: "" });
  expect(selector().textContent).toContain("检测 Agent 中");
  await detect([ready]);
  expect(selector().textContent).toContain("请选择 Agent");
  expect(selector().disabled).toBe(false);
  expect(useHub.getState().sessions[0].agentId).toBe("");
  await act(async () => useHub.setState({ detecting: true }));
  expect(selector().textContent).toContain("请选择 Agent");
});

test("the composer can retry discovery without binding an existing session", async () => {
  await render({ ...session, agentId: "" });
  await detect(new Error("offline"));
  const retry = () => container.querySelector<HTMLButtonElement>('[aria-label="重新检测 Agent"]');
  expect(selector().textContent).toContain("检测失败");
  probe.mockResolvedValueOnce([ready]);
  await act(async () => retry()!.click());
  expect(retry()).toBeNull();
  expect(selector().textContent).toContain("请选择 Agent");
  expect(useHub.getState().sessions[0].agentId).toBe("");
  await detect([]);
  expect(selector().textContent).toContain("无可用 Agent");
  await act(async () => useHub.setState({ detecting: true }));
  expect(selector().textContent).toContain("检测 Agent 中");
});

test("a bound session waits for discovery and retains the last successful result on refresh failure", async () => {
  await render(session);
  expect(selector().textContent).toContain("检测 Agent 中");
  expect(quota()).toContain("检测 Agent 中");
  await act(async () => usage().click());
  expect(accounts()).toContain("检测 Agent 中");
  await detect([ready]);
  expect(selector().textContent).toContain("Codex");
  await detect(new Error("rescan failed"));
  expect(useHub.getState().detections).toEqual([ready]);
  expect(selector().textContent).toContain("Codex");
  expect(quota()).not.toMatch(/未检测到 CLI|检测 Agent 中|检测失败/);
  expect(accounts()).not.toMatch(/未检测到 CLI|检测 Agent 中|检测失败/);
});

test("an initial failure offers retry without claiming that the CLI is missing", async () => {
  await render(session);
  await detect(new Error("probe failed"));
  expect(selector().textContent).toContain("检测失败");
  expect(quota()).toContain("检测失败");
  await act(async () => usage().click());
  expect(accounts()).toContain("检测失败");
  expect(accounts()).not.toContain("未检测到 CLI");
  probe.mockResolvedValueOnce([ready]);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('.usage-overview-actions [aria-label="重新检测 Agent"]')!
      .click(),
  );
  expect(probe).toHaveBeenCalledTimes(2);
  expect(selector().textContent).toContain("Codex");
  expect(quota()).not.toMatch(/未检测到 CLI|检测失败/);
});

test("only a successful negative detection reports a missing CLI", async () => {
  await render(session);
  await detect([{ id: "codex", installed: false }]);
  expect(selector().textContent).toContain("当前 Agent 不可用");
  expect(quota()).toContain("未检测到 CLI");
  await act(async () => usage().click());
  expect(accounts()).toContain("未检测到 CLI");
  await detect(new Error("rescan failed"));
  expect(quota()).toContain("未检测到 CLI");
});

test("voice submission keeps the transcript while discovery changes in an unbound session", async () => {
  const registration = vi.spyOn(voice, "registerVoiceComposer");
  try {
    await render({ ...session, agentId: "" });
    const composer = registration.mock.calls.at(-1)![1];
    const transcript = "保留这一段语音";
    await act(async () => composer.write(transcript));
    await expect(composer.submit(transcript)).rejects.toThrow("检测 Agent 中");
    await detect(new Error("offline"));
    await expect(composer.submit(transcript)).rejects.toThrow("检测失败，请重新检测");
    await detect([ready]);
    await expect(composer.submit(transcript)).rejects.toThrow("请选择 Agent");
    expect(composer.read()).toBe(transcript);
    expect(useHub.getState().sessions[0].agentId).toBe("");
  } finally {
    registration.mockRestore();
  }
});
