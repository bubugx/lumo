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

const { request, pickImages, submitComment } = vi.hoisted(() => ({
  request: vi.fn(),
  pickImages: vi.fn(),
  submitComment: vi.fn(),
}));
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
  return {
    Action: ({ variant, ...props }: Parameters<typeof button>[0] & { variant?: string }) =>
      createElement("div", { "data-variant": variant }, button(props)),
    Pressable: button,
  };
});
vi.mock("../../mobile/mobile-copy", () => ({
  localize: (zh: string) => zh,
  connectionMessage: (message: string) => message,
  mobileLanguage: { getLocale: () => "zh-CN" },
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
  pickTeamChatFiles: pickImages,
  submitTeamCommentWithImages: submitComment,
}));
vi.mock("../../mobile/mobile-theme", () => ({
  useMobileTheme: () => ({ colors: {} }),
  createThemedStyles: () => () => ({}),
}));
vi.mock("../../mobile/MobileIcon", () => ({ default: () => null }));
vi.mock("../../mobile/MobilePageHeader", () => ({
  MobilePageHeader: ({ leading }: { leading: { label: string; onPress: () => void } }) =>
    createElement("button", { onClick: leading.onPress }, leading.label),
}));
vi.mock("../../mobile/MobileTaskFooter", () => ({
  MobileTaskFooter: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../mobile/MobileTabs", () => ({
  MobileTabs: ({
    tabs,
    onChange,
  }: {
    tabs: { value: string; label: string }[];
    onChange: (value: string) => void;
  }) =>
    tabs.map(({ value, label }) =>
      createElement("button", { key: value, onClick: () => onChange(value) }, label),
    ),
}));
vi.mock("../../mobile/MobileActionSheet", () => ({
  MobileActionSheet: ({
    title,
    footer,
    children,
  }: {
    title: string;
    footer: ReactNode;
    children: ReactNode;
  }) => createElement("div", { role: "dialog", "aria-label": title }, children, footer),
}));
vi.mock("../../mobile/TeamMemberAvatar", () => ({ TeamMemberAvatar: () => null }));
vi.mock("../../mobile/MobileFormControls", () => ({
  FieldInput: ({
    value,
    onChangeText,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
  }) =>
    createElement("input", {
      value,
      onChange: (event) => onChangeText?.(event.currentTarget.value),
    }),
}));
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
  vi.useRealTimers();
  request.mockReset();
  pickImages.mockReset();
  submitComment.mockReset();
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

it("uses different button variants and opens membership forms over the current list", async () => {
  request.mockResolvedValue({ enabled: true, teams: [], tasks: [], total: 0 });
  await render(1, false);
  const buttons = () => Array.from(container.querySelectorAll("button"));
  const join = buttons().find((node) => node.textContent === "加入团队")!;
  const create = buttons().find((node) => node.textContent === "创建团队")!;
  expect(join.parentElement?.dataset.variant).toBe("default");
  expect(create.parentElement?.dataset.variant).toBe("primary");
  for (const trigger of [join, create]) {
    await act(async () => trigger.click());
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe(trigger.textContent);
    expect(container.textContent).toContain("加入一个团队");
    await act(async () =>
      buttons()
        .find((node) => node.textContent === "取消")!
        .click(),
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  }
});

it("opens the discussion composer over the selected task tab", async () => {
  request.mockResolvedValue(detail);
  await render(1);
  const click = (name: string) =>
    act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((node) => node.textContent === name)!
        .click(),
    );
  await click("讨论");
  await click("发起讨论");
  expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("发起讨论");
  expect(container.textContent).toContain(task.title);
  expect(container.textContent).toContain("暂无讨论");
  await click("取消");
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).toContain("暂无讨论");
});

it("posts an image-only task comment and shows its attachment after refreshing the details", async () => {
  const image = { name: "evidence.png", data: "aW1hZ2U=" };
  request.mockResolvedValueOnce(detail).mockResolvedValue({
    ...detail,
    task: {
      ...task,
      comments: [
        {
          id: "image-comment",
          author: "self",
          text: "",
          at: 1,
          attachments: [{ name: image.name, size: 5, mime: "image/png" }],
        },
      ],
    },
  });
  pickImages.mockResolvedValue([image]);
  submitComment.mockResolvedValue({ teamId: task.teamId, taskId: task.id });
  await render(1);
  const button = (name: string) =>
    Array.from(container.querySelectorAll("button")).find((item) => item.textContent === name)!;
  const click = (name: string) => act(async () => button(name).click());
  await click("评论");
  expect(button("发送").disabled).toBe(true);
  await click("添加图片");
  expect(pickImages).toHaveBeenCalledWith([], true);
  expect(button("发送").disabled).toBe(false);
  await click("发送");
  expect(submitComment).toHaveBeenCalledWith("host", {
    action: "comment",
    taskId: task.id,
    text: "",
    images: [image],
    commandId: "request",
  });
  expect(container.textContent).toContain("预览图片");
  expect(button("发送").disabled).toBe(true);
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

it("keeps a mobile comment and its image draft when visiting a child task", async () => {
  const child = { ...task, id: "child", title: "子任务", stage: "done" };
  request.mockImplementation(async (_host, _method, { id }) =>
    id === child.id ? { task: child, children: [] } : detail,
  );
  pickImages.mockResolvedValue([{ name: "parent.png", data: "aW1hZ2U=" }]);
  await render(1);
  const click = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((node) => node.textContent === label)!.click(),
    );
  const input = () => container.querySelector<HTMLInputElement>("input")!;
  await click("评论");
  await act(async () => {
    const field = input();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "保留这条上级任务评论",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("添加图片");
  expect(container.textContent).toContain("parent.png");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((node) => node.textContent?.startsWith(child.title))!
      .click(),
  );
  await click("评论");
  expect(input().value).toBe("");
  expect(container.textContent).not.toContain("parent.png");
  await click("返回上级任务");
  expect(input().value).toBe("保留这条上级任务评论");
  expect(container.textContent).toContain("parent.png");
});

async function renderChat() {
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
}

it("ignores a late history page after polling loses access to the chat", async () => {
  vi.useFakeTimers();
  const page = Promise.withResolvers<unknown>();
  const recent = { id: "recent", seq: 2, at: 100, author: "self", text: "最新消息" };
  request.mockImplementation(async (_host, method, args) => {
    if (method === "team_chat_read") return;
    if (args.before === 2) return page.promise;
    if (args.recallFrom === 2) throw Error("无法访问群聊");
    return { messages: [recent], pending: [], hasOlder: true };
  });
  await renderChat();
  const earlier = Array.from(container.querySelectorAll("button")).find(
    (node) => node.textContent === "加载更早消息",
  )!;
  await act(async () => earlier.click());
  expect(request).toHaveBeenLastCalledWith("host", "team_chat_state", {
    teamId: "team",
    before: 2,
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1600);
  });
  expect(request).toHaveBeenLastCalledWith("host", "team_chat_state", {
    teamId: "team",
    recallFrom: 2,
  });
  expect(container.textContent).toContain("无法访问群聊");
  expect(container.textContent).not.toContain(recent.text);
  await act(async () =>
    page.resolve({ messages: [{ ...recent, id: "earlier", seq: 1, text: "历史消息" }] }),
  );
  expect(container.textContent).not.toContain("历史消息");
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
  await renderChat();
  expect(container.textContent).toContain("预览图片");
});
