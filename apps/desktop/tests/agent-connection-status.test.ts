// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPage } from "../src/components/Management";
import { useHub } from "../src/lib/store";
import { call } from "../src/lib/bridge";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Detection, Session } from "../src/lib/types";

vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  desktop: false,
  call: vi.fn(async () => ({ name: "Test device" })),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

const seed = useHub.getState();
const ids = ["hermes", "cline", "kimi", "pi-roam", "pi"].filter((id) =>
  seed.agents.some((agent) => agent.id === id),
);
const detections: Detection[] = ids.map((id) => ({
  id,
  installed: true,
  readiness: "unknown",
  detail: "首次对话将验证模型访问。",
}));
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(call).mockImplementation(async (command) =>
    command === "detect_agents" ? detections.map((item) => ({ ...item })) : undefined,
  );
  useHub.setState({
    ...seed,
    agents: seed.agents.filter((agent) => ids.includes(agent.id)),
    sessions: [],
    detections,
    settingsTarget: { tab: "agents" },
  });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  useHub.setState(seed);
  await setLanguagePreference("system");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["zh-CN", "en"] as const)(
  "shows successful conversations instead of pending status after refresh in %s",
  async (locale) => {
    await setLanguagePreference(locale);
    await act(async () => root.render(createElement(SettingsPage)));
    const statuses = () =>
      [...element.querySelectorAll(".agent-name-line .agent-readiness")].map(
        (item) => item.textContent,
      );
    expect(statuses()).toHaveLength(ids.length);
    expect(
      statuses().every((value) => value?.includes(locale === "en" ? "Unverified" : "待确认")),
    ).toBe(true);

    const sessions: Session[] = ids.map((agentId) => ({
      id: `session-${agentId}`,
      name: "Existing successful conversation",
      workspaceId: "",
      agentId,
      profileId: "",
      mode: "single",
      roleIds: [],
      nativeIds: {},
      status: "completed",
      created: 1,
      messages: [
        {
          id: `reply-${agentId}`,
          runId: `run-${agentId}`,
          role: "assistant",
          name: agentId,
          agentId,
          nativeKey: `${agentId}//`,
          profileId: "",
          status: "completed",
          time: 1,
          finishedAt: 2,
          blocks: [{ id: "answer", type: "text", text: "Successful reply" }],
        },
      ],
    }));
    await act(async () => useHub.setState({ sessions }));
    expect(statuses()).toEqual(
      Array(ids.length).fill(locale === "en" ? "Conversation verified" : "对话已验证"),
    );
    expect(element.textContent).not.toContain("首次对话将验证模型访问");

    await act(async () => useHub.getState().detect());
    expect(statuses()).toEqual(
      Array(ids.length).fill(locale === "en" ? "Conversation verified" : "对话已验证"),
    );
    expect(useHub.getState().detections.every((item) => item.readiness === "unknown")).toBe(true);
  },
);
