// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DetectedAgents } from "../src/components/DetectedAgents";
import { SetupConnection } from "../src/components/SetupConnection";
import {
  canStartLaunch,
  detectedLaunchAgents,
  inspectLaunchSelection,
} from "../src/lib/launch-selection";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Agent, Detection } from "../src/lib/types";

const mocks = vi.hoisted(() => ({ modelPicker: vi.fn(() => null) }));
vi.mock("../src/lib/store", () => ({
  useHub: () => ({ providerInstances: [], profiles: [] }),
}));
vi.mock("../src/components/ModelPicker", () => ({ ModelPicker: mocks.modelPicker }));
vi.mock("../src/components/ProviderAccounts", () => ({ ProviderInstancePicker: () => null }));

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  await setLanguagePreference("system");
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("shows an installed Kimi desktop alongside runnable CLIs and preserves the missing-component status", async () => {
  const agents = [
    { id: "cline", name: "Cline", protocol: "acp", command: "cline", args: ["--acp"] },
    { id: "kimi", name: "Kimi", protocol: "acp", command: "kimi", args: ["acp"] },
    { id: "pi", name: "Pi", protocol: "acp", command: "pi-acp", args: [] },
  ] as Agent[];
  const detail = "已找到 Kimi Code 桌面版，需要安装兼容的连接组件。";
  const detections: Detection[] = [
    { id: "cline", installed: true, readiness: "ready" },
    {
      id: "kimi",
      installed: false,
      desktopBundle: true,
      readiness: "unavailable",
      version: "Kimi Code 桌面版",
      detail,
    },
    { id: "pi", installed: false },
  ];
  const select = vi.fn();
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        createElement(DetectedAgents, {
          detected: detectedLaunchAgents({ agents, detections }),
          selectedId: "cline",
          selectedNeedsLogin: false,
          busy: false,
          onSelect: select,
        }),
      ),
    );
    const buttons = [...element.querySelectorAll<HTMLButtonElement>(".setup-detected-agent")];
    expect(buttons).toHaveLength(2);
    const kimi = buttons.find((button) => button.textContent?.includes("Kimi"));
    expect(kimi?.textContent).toContain("已找到桌面版");
    expect(kimi?.textContent).toContain("需要连接组件");
    await act(async () => kimi!.click());
    expect(select).toHaveBeenCalledWith("kimi");
    const status = inspectLaunchSelection(
      { agents, detections, profiles: [], providerInstances: [] },
      { agentId: "kimi", profileId: "" },
    );
    expect(status).toEqual({ state: "install", reason: detail });
    expect(canStartLaunch(status)).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(
  (["zh-CN", "en"] as const).flatMap((locale) =>
    [
      { id: "kimi", name: "Kimi", detail: undefined, english: "compatible connection component" },
      {
        id: "qwen",
        name: "Qwen Code",
        detail:
          "Qwen Code 桌面版的内置 CLI 不可用。请更新桌面版后重新检测，或安装独立 Qwen Code CLI。",
        english:
          "Qwen Code Desktop’s bundled CLI is unavailable. Update the app and scan again, or install the standalone Qwen Code CLI.",
      },
      {
        id: "qwen",
        name: "Qwen Code",
        detail: "Qwen Code 桌面版检测超时。首次启动可能较慢，请稍后重新检测。",
        english:
          "Qwen Code Desktop took too long to respond. The first launch can be slow. Please scan again shortly.",
      },
    ].map((fixture) => ({ locale, ...fixture })),
  ),
)(
  "keeps an incomplete $name desktop selectable with localized details in $locale: $detail",
  async ({ locale, id, name, detail, english: translated }) => {
    await setLanguagePreference(locale);
    const agent = {
      id,
      name,
      protocol: "acp",
      command: id,
      args: id === "qwen" ? ["--acp"] : ["acp"],
    } as Agent;
    const state = {
      agents: [agent],
      detections: [
        { id, installed: false, desktopBundle: true, readiness: "unavailable", detail },
      ] as Detection[],
      profiles: [],
      providerInstances: [],
    };
    const choice = { agentId: id, profileId: "" };
    const status = inspectLaunchSelection(state, choice);
    const element = document.createElement("div");
    const root = createRoot(element);
    try {
      await act(async () =>
        root.render(
          createElement(SetupConnection, {
            agent,
            choice,
            onChange: vi.fn(),
            detected: detectedLaunchAgents(state),
            status,
            busy: false,
            a2a: {
              active: false,
              agents: [],
              selectedId: "",
              hint: "",
              onSelect: vi.fn(),
              onAdd: vi.fn(),
            },
            onAccount: vi.fn(),
            onModel: vi.fn(),
          }),
        ),
      );
      const english = locale === "en";
      expect(element.querySelector(".setup-detected-agent")?.textContent).toContain(
        english ? "Connection component required" : "需要连接组件",
      );
      expect(element.querySelector("[role=combobox]")?.textContent).toContain(
        english ? `${name} · Desktop app found` : `${name} · 已找到桌面版`,
      );
      expect(element.querySelectorAll("[role=tab]")).toHaveLength(3);
      expect(status.state).toBe("install");
      expect(status.reason).toContain(english ? translated : detail || "兼容的连接组件");
      expect(element.querySelector(".setup-hint")?.textContent).toBe(status.reason);
      if (detail) {
        expect(element.querySelector(".setup-detected-agent")?.getAttribute("title")).toBe(
          english ? translated : detail,
        );
        expect(state.detections[0].detail).toBe(detail);
      }
      if (english) {
        expect(element.querySelector(".setup-hint")?.textContent).not.toMatch(/[\u4e00-\u9fff]/);
      }
      expect(canStartLaunch(status)).toBe(false);
      expect(mocks.modelPicker).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  },
);
