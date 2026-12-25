// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Conversation } from "../src/components/Conversation";
import { UsageViewer } from "../src/components/UsageViewer";
import { useHub } from "../src/lib/store";
import type { Session } from "../src/lib/types";

test("startup waits for discovery before reporting a missing Agent or CLI", async () => {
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
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const selector = () => container.querySelector('[aria-label="选择 Agent"]')?.textContent;
  const quota = () =>
    container.querySelector('[aria-label="用量统计"]')?.getAttribute("aria-description");
  try {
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
    expect(selector()).toContain("检测 Agent 中");
    expect(quota()).toContain("检测 Agent 中");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="用量统计"]')!.click(),
    );
    const accounts = () => document.querySelector('[aria-label="各 Agent 订阅额度"]')?.textContent;
    expect(accounts()).toContain("检测 Agent 中");
    await act(async () =>
      useHub.setState({ detecting: false, detections: [{ id: "codex", installed: false }] }),
    );
    expect(selector()).toContain("当前 Agent 不可用");
    expect(quota()).toContain("未检测到 CLI");
    expect(accounts()).toContain("未检测到 CLI");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="用量统计"]')!.click(),
    );
    await act(async () =>
      useHub.setState({ sessions: [{ ...session, agentId: "" }], detecting: true, detections: [] }),
    );
    expect(selector()).toContain("检测 Agent 中");
    await act(async () => useHub.setState({ detecting: false }));
    expect(selector()).toContain("无可用 Agent");
    await act(async () =>
      useHub.setState({ detecting: true, detections: [{ id: "codex", installed: true }] }),
    );
    expect(selector()).toContain("Codex");
    expect(quota()).not.toMatch(/未检测到 CLI|检测 Agent 中/);
  } finally {
    await act(async () => root.unmount());
    useHub.setState(previous, true);
    vi.unstubAllGlobals();
    container.remove();
  }
});
