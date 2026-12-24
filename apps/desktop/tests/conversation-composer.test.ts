// @vitest-environment jsdom
import type { Editor } from "@tiptap/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Conversation } from "../src/components/Conversation";
import { composerDraftKey, writeVoiceDraft } from "../src/lib/composer-draft";
import { useHub } from "../src/lib/store";
import type { Session } from "../src/lib/types";

const { renderProgress } = vi.hoisted(() => ({ renderProgress: vi.fn(() => null) }));
vi.mock("../src/components/TeamProgress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/components/TeamProgress")>()),
  TeamProgress: renderProgress,
}));

test("ordinary typing keeps the conversation stable and submits the latest persisted draft", async () => {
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
    mode: "single",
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
    });

    await act(async () => writeVoiceDraft("", session.id, "语音替换"));
    expect(view.textContent).toBe("语音替换");
    await act(async () => submit.click());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["语音替换"]);
    await act(async () => {
      view.editor.commands.insertContentAt(view.editor.state.doc.content.size - 1, "继续输入");
      accept?.();
    });
    expect(view.textContent).toBe("语音替换继续输入");
    expect(JSON.parse(localStorage.getItem(key)!).text).toBe("语音替换继续输入");
    await act(async () => submit.click());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["语音替换", "语音替换继续输入"]);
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
});
