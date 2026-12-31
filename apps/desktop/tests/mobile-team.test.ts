// @vitest-environment jsdom
import React, { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TeamChat } from "../../mobile/TeamChat";
import { MemberTeamTasks } from "../../mobile/MemberTeamTasks";
import type { CollaborationTask } from "@lumo/protocol/team-collaboration";

type NativeView = {
  children: ReactNode;
  onLayout?: (event: {
    nativeEvent: { layout: { width?: number; y?: number; height: number } };
  }) => void;
  onScroll?: (event: { nativeEvent: Record<string, unknown> }) => void;
};

const request = vi.hoisted(() => vi.fn());
vi.mock("../../mobile/connection", () => ({ connection: { requestToDevice: request } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "request" }));
vi.mock("react-native", () => ({
  View: ({ children, onLayout }: NativeView) => {
    React.useLayoutEffect(() => {
      onLayout?.({ nativeEvent: { layout: { y: 10, height: 2600 } } });
    }, []);
    return createElement("div", null, children);
  },
  Text: ({ children }: { children: ReactNode }) => createElement("span", null, children),
  ScrollView: ({ children, onLayout, onScroll }: NativeView) => {
    React.useLayoutEffect(() => {
      onLayout?.({ nativeEvent: { layout: { width: 360, height: 500 } } });
      onScroll?.({
        nativeEvent: {
          contentOffset: { y: 2100 },
          contentSize: { height: 2610 },
          layoutMeasurement: { height: 500 },
        },
      });
    }, []);
    return children;
  },
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
  Platform: { OS: "ios" },
  StyleSheet: { hairlineWidth: 1, create: (style: unknown) => style },
  ActivityIndicator: () => null,
}));
vi.mock("../../mobile/MobileControls", () => {
  const button = ({
    title,
    children,
    disabled,
    onPress,
  }: {
    title?: string;
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
  }) => createElement("button", { disabled, onClick: onPress }, title || children);
  return { Action: button, Pressable: button };
});
vi.mock("../../mobile/mobile-copy", () => ({
  localize: (zh: string) => zh,
  connectionMessage: (message: string) => message,
}));
vi.mock("../../mobile/mobile-language", () => ({ useMobileLocale: () => "zh-CN" }));
vi.mock("../../mobile/TeamChatComposer", () => ({ TeamChatComposer: () => null }));
vi.mock("../../mobile/TeamChatAttachment", () => ({
  TeamChatAttachment: ({ nearViewport }: { nearViewport: boolean }) =>
    nearViewport ? "预览图片" : "未加载",
}));
vi.mock("../../mobile/team-chat", () => ({
  emptyTeamDraft: { text: "", references: [], files: [] },
  emptyChat: { messages: [], pending: [] },
  plainTeamChatText: (text: string) => text,
  lumoChatMention: "lumo",
  teamChatCall: request,
}));
vi.mock("../../mobile/mobile-theme", () => ({
  useMobileTheme: () => ({ colors: {} }),
  createThemedStyles: () => () => ({}),
}));
vi.mock("../../mobile/MobileIcon", () => ({ default: () => null }));
vi.mock("../../mobile/MobilePageHeader", () => ({ MobilePageHeader: () => null }));
vi.mock("../../mobile/MobileTaskFooter", () => ({ MobileTaskFooter: () => null }));
vi.mock("../../mobile/MobileTabs", () => ({ MobileTabs: () => null }));
vi.mock("../../mobile/TeamMemberAvatar", () => ({ TeamMemberAvatar: () => null }));
vi.mock("../../mobile/MobileFormControls", () => ({ FieldInput: "input" }));
vi.mock("../../mobile/PreferenceSelect", () => ({ PreferenceSelect: () => null }));
vi.mock("../../mobile/FileTypeIcon", () => ({ FileTypeIcon: () => null }));

const task: CollaborationTask = {
  id: "task",
  teamId: "team",
  title: "编写报告",
  instruction: "整理会议记录",
  group: "",
  type: "",
  createdBy: "author",
  updatedAt: 1,
  reviewer: "author",
  assigner: "author",
  assignee: "self",
  stage: "offered",
  revision: 1,
  deliveries: [],
  threads: [],
  events: [],
};
const detail = { task, children: [{ id: "child", title: "子任务", stage: "done" }] };
const chatTask = {
  task,
  team: { id: "team", name: "Team", groups: [], types: [], members: [] },
  memberId: "self",
  onBack: vi.fn(),
};
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});
async function render(version: number, fromChat = true) {
  await act(async () =>
    root.render(
      createElement(MemberTeamTasks, {
        deviceId: "host",
        visible: true,
        connected: true,
        deliveryAvailable: false,
        chatTask: fromChat ? chatTask : undefined,
        version,
      }),
    ),
  );
}
afterEach(async () => {
  await act(async () => root.unmount());
  request.mockReset();
  vi.unstubAllGlobals();
});

it("clears an initial team list error after retry succeeds", async () => {
  request
    .mockRejectedValueOnce(Error("连接中断"))
    .mockResolvedValueOnce({ enabled: true, teams: [], tasks: [], total: 0 });
  await render(1, false);
  expect(container.textContent).toContain("连接中断");
  await act(async () => container.querySelector("button")!.click());
  expect(container.textContent).toContain("加入一个团队");
  expect(container.textContent).not.toContain("连接中断");
});

it("drops both loaded and chat details when the host no longer returns the task", async () => {
  request
    .mockResolvedValueOnce(detail)
    .mockRejectedValueOnce(Error("无法查看该团队任务"))
    .mockResolvedValueOnce(detail);
  await render(1);
  expect(container.textContent).toContain(task.instruction);
  await render(2);
  expect(container.textContent).toContain("无法查看该团队任务");
  expect(container.textContent).not.toContain(task.instruction);
  expect(container.textContent).not.toContain("接收任务");
  await render(3);
  expect(container.textContent).toContain(task.instruction);
  expect(container.textContent).not.toContain("无法查看该团队任务");
});

it("distinguishes a withdrawn child assignment from a pending acceptance", async () => {
  request.mockResolvedValueOnce({
    task,
    children: [
      { id: "withdrawn", title: "整理", stage: "offered", assignee: "" },
      { id: "pending", title: "复核", stage: "offered", assignee: "self" },
    ],
  });
  await render(1);
  expect(container.textContent).toContain("整理未分派");
  expect(container.textContent).toContain("复核待接收");
});

it("prevents child navigation until the parent command has settled", async () => {
  const command = Promise.withResolvers<{ detail: typeof detail }>();
  request
    .mockResolvedValueOnce(detail)
    .mockReturnValueOnce(command.promise)
    .mockResolvedValue(detail);
  await render(1);
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) =>
      node.textContent?.includes(label),
    )!;
  await act(async () => button("接收任务").click());
  expect(button("子任务").disabled).toBe(true);
  await act(async () => command.resolve({ detail }));
  expect(button("子任务").disabled).toBe(false);
});

it("loads a visible attachment even when the start of the message is several screens away", async () => {
  request.mockResolvedValue({
    messages: [
      {
        id: "long",
        seq: 1,
        at: 100,
        author: "self",
        text: "line\n".repeat(100),
        attachments: [{ name: "preview.png", size: 2000, mime: "image/png" }],
      },
    ],
    pending: [],
  });
  await act(async () =>
    root.render(
      createElement(TeamChat, {
        header: null,
        deviceId: "host",
        connected: true,
        foreground: true,
        visible: true,
        deliveryAvailable: false,
        self: "self",
        tasks: [],
        team: chatTask.team,
        saveDraft: vi.fn(),
      }),
    ),
  );
  expect(container.textContent).toContain("预览图片");
});
