// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Conversation } from "../src/components/Conversation";
import { UsageViewer } from "../src/components/UsageViewer";
import { setLanguagePreference } from "../src/lib/i18n";
import { useHub } from "../src/lib/store";
import type { Session } from "../src/lib/types";

test.each([
  {
    language: "zh-CN",
    agentPicker: "选择 Agent",
    usage: "用量统计",
    quotas: "各 Agent 订阅额度",
    pending: "正在检测 Agent",
    unavailable: "当前 Agent 不可用",
    missingCli: "未检测到 CLI",
    noAgent: "无可用 Agent",
  },
  {
    language: "en",
    agentPicker: "Choose an agent",
    usage: "Usage statistics",
    quotas: "Quotas for each Agent subscription.",
    pending: "Detecting agents",
    unavailable: "Current agent unavailable",
    missingCli: "CLI not detected",
    noAgent: "No agent available",
  },
] as const)(
  "reports pending Agent discovery before unavailable results ($language)",
  async (copy) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = useHub.getState();
    const session: Session = {
      id: "discovery-test",
      name: "Discovery test",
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
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const selector = () =>
      container.querySelector(`[aria-label="${copy.agentPicker}"]`)?.textContent;
    const usage = () => container.querySelector<HTMLButtonElement>(`[aria-label="${copy.usage}"]`)!;
    const quota = () => usage().getAttribute("aria-description");
    const accounts = () => document.querySelector(`[aria-label="${copy.quotas}"]`)?.textContent;
    try {
      await setLanguagePreference(copy.language);
      useHub.setState({
        activeSession: session.id,
        sessions: [session],
        detecting: true,
        detections: [],
      });
      await act(async () =>
        root.render(
          createElement(Fragment, null, createElement(Conversation), createElement(UsageViewer)),
        ),
      );
      expect(selector()).toContain(copy.pending);
      expect(quota()).toContain(copy.pending);
      await act(async () => usage().click());
      expect(accounts()).toContain(copy.pending);
      await act(async () =>
        useHub.setState({ detecting: false, detections: [{ id: "codex", installed: false }] }),
      );
      expect(selector()).toContain(copy.unavailable);
      expect(quota()).toContain(copy.missingCli);
      expect(accounts()).toContain(copy.missingCli);
      await act(async () => usage().click());
      await act(async () =>
        useHub.setState({
          sessions: [{ ...session, agentId: "" }],
          detecting: true,
          detections: [],
        }),
      );
      expect(selector()).toContain(copy.pending);
      await act(async () => useHub.setState({ detecting: false }));
      expect(selector()).toContain(copy.noAgent);
      await act(async () =>
        useHub.setState({
          sessions: [session],
          detecting: true,
          detections: [{ id: "codex", installed: true }],
        }),
      );
      expect(selector()).toContain("Codex");
      expect(quota()).not.toContain(copy.pending);
      expect(quota()).not.toContain(copy.missingCli);
    } finally {
      await act(async () => root.unmount());
      useHub.setState(previous, true);
      await setLanguagePreference("system");
      vi.unstubAllGlobals();
      container.remove();
    }
  },
);
