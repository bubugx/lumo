// @vitest-environment jsdom
import type { Editor } from "@tiptap/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Conversation } from "../src/components/Conversation";
import { composerDraftKey } from "../src/lib/composer-draft";
import { useHub } from "../src/lib/store";
import type { Session } from "../src/lib/types";
import { rememberAgentSelection } from "../src/lib/agent-selection";

const { renderProgress } = vi.hoisted(() => ({ renderProgress: vi.fn(() => null) }));
vi.mock("../src/components/TeamProgress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/components/TeamProgress")>()),
  TeamProgress: renderProgress,
}));

test.each(["single", "team"] as const)(
  "typing and accepting keeps the latest %s draft",
  verifyTyping,
);

async function verifyTyping(mode: Session["mode"]) {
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
    id: "composer-test",
    name: "草稿测试",
    workspaceId: "",
    agentId: "codex",
    profileId: "",
    roleIds: [],
    nativeIds: {},
    created: 1,
    mode,
    status: "idle",
    messages: [],
  };
  let accept: (() => void) | undefined;
  const send = vi.fn<typeof previous.send>().mockImplementation(
    (_text, _files, options) =>
      new Promise<void>((resolve) => {
        accept = () => {
          options?.onAccepted?.();
          resolve();
        };
      }),
  );
  const key = composerDraftKey("", session.id);
  const roleSelection = mode === "team" ? { mode, roleIds: ["composer-review"] } : undefined;
  if (roleSelection)
    localStorage.setItem(key, JSON.stringify({ text: "", mentionIds: [], roleSelection }));
  useHub.setState({ activeSession: session.id, sessions: [session], send });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Conversation)));
    const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
    const submit = container.querySelector<HTMLButtonElement>('button[aria-label="发送任务"]')!;
    expect(submit.disabled).toBe(true);
    renderProgress.mockClear();
    await act(async () => view.editor.commands.insertContent("初稿"));
    expect(submit.disabled).toBe(false);
    expect(renderProgress).not.toHaveBeenCalled();
    await act(async () => view.editor.commands.clearContent());
    expect(submit.disabled).toBe(true);
    expect(renderProgress).not.toHaveBeenCalled();
    await act(async () => view.editor.commands.insertContent("初稿"));

    renderProgress.mockClear();
    for (const fragment of ["甲", "乙", "丙"]) {
      await act(async () => view.editor.commands.insertContent(fragment));
    }
    expect(renderProgress).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      text: "初稿甲乙丙",
      mentionIds: [],
      ...(roleSelection && { roleSelection }),
    });

    await act(async () => submit.click());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["初稿甲乙丙"]);
    expect(send.mock.calls[0][2]?.mentionIds).toEqual(
      roleSelection ? ["role-assignment:composer-review"] : [],
    );
    await act(async () => {
      view.editor.commands.insertContentAt(view.editor.state.doc.content.size - 1, "继续输入");
      accept?.();
    });
    expect(view.textContent).toBe("初稿甲乙丙继续输入");
    expect(JSON.parse(localStorage.getItem(key)!).text).toBe("初稿甲乙丙继续输入");
    await act(async () => submit.click());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["初稿甲乙丙", "初稿甲乙丙继续输入"]);
    expect(send.mock.calls[1][2]?.mentionIds).toEqual([]);
    await act(async () => accept?.());
    expect(localStorage.getItem(key)).toBeNull();
    expect(submit.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    useHub.setState(previous, true);
    localStorage.removeItem(key);
    vi.unstubAllGlobals();
    container.remove();
  }
}

test.each([
  { composing: false, text: "检查第12项任务" },
  { composing: true, text: "检查第12项任务" },
  { composing: false, text: "1. 核对图片中的文字\n2. 补充验收结果" },
])(
  "editing the last of twelve queued image tasks restores its text ($text, IME: $composing)",
  async ({ composing, text }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    // jsdom has no text layout for ProseMirror's delayed focus/scroll.
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [new DOMRect()],
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
    const previous = useHub.getState();
    const queued = Array.from({ length: 12 }, (_, index) => ({
      id: `queued-${index}`,
      role: "user" as const,
      name: "你",
      time: index,
      blocks: [
        {
          id: `body-${index}`,
          type: "text" as const,
          text: index === 11 ? text : `检查第${index + 1}项任务`,
        },
      ],
      attachments: [
        { id: `image-${index}`, name: `image-${index}.png`, path: "", mime: "image/png", size: 1 },
      ],
    }));
    const session: Session = {
      id: "queue-composer-test",
      name: "队列回填测试",
      workspaceId: "",
      agentId: "codex",
      profileId: "",
      roleIds: [],
      nativeIds: {},
      created: 1,
      mode: "single",
      status: "thinking",
      messages: [],
      queuedMessages: queued,
    };
    const key = composerDraftKey("", session.id);
    localStorage.removeItem(key);
    useHub.setState({ activeSession: session.id, sessions: [session], save: async () => {} });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(createElement(Conversation)));
      const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
      const editorText = () =>
        view.editor.state.doc.textBetween(0, view.editor.state.doc.content.size, "\n\n", "\n");
      expect(container.querySelectorAll(".queued-message")).toHaveLength(12);
      if (composing)
        await act(async () => {
          view.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        });
      await act(async () => {
        const tasks = container.querySelectorAll<HTMLButtonElement>(".queue-task-text");
        tasks[11].click();
      });
      expect(useHub.getState().sessions[0].queuedMessages?.length).toBe(11);
      expect(container.querySelector(".composer-attachments")?.textContent).toContain(
        "image-11.png",
      );
      expect(JSON.parse(localStorage.getItem(key)!).text).toBe(text);
      expect(editorText()).toBe(text);
      if (composing) {
        await act(async () => {
          view.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
        expect(editorText()).toBe(text);
        expect(JSON.parse(localStorage.getItem(key)!).text).toBe(text);
      }
      await act(async () => {
        view.editor.commands.insertContentAt(view.editor.state.doc.content.size - 1, "补充");
      });
      const amended = text.replaceAll("\n", "  \n") + "补充";
      expect(editorText()).toBe(text + "补充");
      expect(JSON.parse(localStorage.getItem(key)!).text).toBe(amended);
      await act(async () => {
        container.querySelectorAll<HTMLButtonElement>(".queue-task-text")[10].click();
      });
      expect(useHub.getState().sessions[0].queuedMessages?.length).toBe(10);
      expect(JSON.parse(localStorage.getItem(key)!).text).toBe(amended + "\n\n检查第11项任务");
      expect(editorText()).toBe(text + "补充\n\n检查第11项任务");
      const attachments = container.querySelector(".composer-attachments")?.textContent;
      expect(attachments).toContain("image-11.png");
      expect(attachments).toContain("image-10.png");
    } finally {
      await act(async () => root.unmount());
      useHub.setState(previous, true);
      localStorage.removeItem(key);
      Reflect.deleteProperty(Range.prototype, "getClientRects");
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      vi.unstubAllGlobals();
      container.remove();
    }
  },
);

test("new task send keeps the displayed native account when its login expires", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const previous = useHub.getState();
  const saved = new Map(
    ["lumo.agent-selections.v1", "lumo.last-agent-selection.v1"].map((key) => [
      key,
      localStorage.getItem(key),
    ]),
  );
  rememberAgentSelection({ agentId: "codex", profileId: "", nativeModel: "chosen-model" });
  const send = vi.fn<typeof previous.send>(async (_text, _files, options) => {
    options?.onAccepted?.();
  });
  useHub.setState({
    activeSession: "",
    activeWorkspace: "",
    sessions: [],
    workspaces: [],
    profiles: [
      {
        id: "company",
        name: "公司网关",
        protocol: "auto",
        baseUrl: "https://example.test",
        model: "company-model",
        hasKey: true,
      },
    ],
    detections: [{ id: "codex", installed: true, readiness: "login_required" }],
    send,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Conversation)));
    expect(container.textContent).toContain("请先连接所选 Agent 的账号");
    const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
    await act(async () => view.editor.commands.insertContent("保留当前账号执行任务"));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="发送任务"]')!.click(),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(useHub.getState().sessions[0]).toMatchObject({
      agentId: "codex",
      profileId: "",
      nativeModel: "chosen-model",
    });
  } finally {
    await act(async () => root.unmount());
    useHub.setState(previous, true);
    localStorage.removeItem(composerDraftKey("", undefined));
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    vi.unstubAllGlobals();
    container.remove();
  }
});
