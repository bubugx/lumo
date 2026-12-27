// @vitest-environment jsdom
import type { Editor } from "@tiptap/core";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ArtifactImagePreview } from "../src/components/ArtifactImagePreview";
import { Conversation } from "../src/components/Conversation";
import {
  addFileReference,
  FileReferenceButton,
  FileReferenceMenu,
} from "../src/components/FileReferenceMenu";
import * as bridge from "../src/lib/bridge";
import type { PluginDraft } from "../src/lib/plugin-composer";
import { handleEvent, useHub } from "../src/lib/store";
import type { Session } from "../src/lib/types";

vi.mock("../src/components/Companion", () => ({ Companion: () => null }));

test("sending a whole artifact shows one preview card and keeps a separately quoted excerpt", async () => {
  const previous = useHub.getState();
  const session: Session = {
    id: "artifact-chat",
    name: "产物测试",
    renamed: true,
    directory: "/fixture",
    workspaceId: "",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    nativeIds: {},
    messages: [],
    status: "idle",
    created: 1,
  };
  const name = "验收清单.md";
  const path = `artifacts/${name}`;
  const attachment = {
    id: "artifact-file",
    name,
    path: `/fixture/imported/${name}`,
    mime: "text/markdown",
    size: 1024,
  };
  const data = btoa("# Review notes");
  const target = { sessionId: session.id, cwd: session.directory!, path };
  const native = vi.spyOn(bridge, "call").mockImplementation(async (command, args) => {
    if (command === "read_preview_asset") return { data };
    if (command === "import_attachment") return attachment;
    if (command === "run_agent") {
      const { runId, sessionId } = args!.request as { runId: string; sessionId: string };
      handleEvent({ runId, sessionId, kind: "done", data: { status: "completed" } });
    }
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  useHub.setState({ activeSession: session.id, sessions: [session] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(
          Fragment,
          null,
          createElement(FileReferenceButton, { target }),
          createElement(Conversation),
        ),
      ),
    );
    const { editor } = container.querySelector('[role="textbox"]') as HTMLElement & {
      editor: Editor;
    };
    editor.setOptions({
      editorProps: { ...editor.options.editorProps, handleScrollToSelection: () => true },
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="将文件添加到会话"]')!.click(),
    );
    await act(() => addFileReference(target, "检查文档中的签署步骤"));
    expect(native).toHaveBeenCalledWith("import_attachment", { sessionId: session.id, name, data });
    expect(container.querySelectorAll(".composer .text-reference-chip")).toHaveLength(2);
    await act(async () => editor.commands.insertContent("核对这份清单"));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="发送任务"]')!.click(),
    );

    const sent = useHub.getState().sessions[0];
    expect(sent.status).toBe("completed");
    expect(native).toHaveBeenCalledWith("run_agent", {
      request: expect.objectContaining({
        attachments: [attachment],
        prompt: expect.stringContaining(`文件：${path}`),
      }),
    });
    const message = container.querySelector("article.message.user")!;
    const preview = message.querySelector<HTMLButtonElement>(`[aria-label="预览附件 ${name}"]`);
    expect(preview?.disabled).toBe(false);
    expect(message.querySelectorAll(".attachment-card")).toHaveLength(1);
    const references = () =>
      Array.from(message.querySelectorAll(".text-reference-trigger"), (chip) => chip.textContent);
    expect(references()).toEqual([`${name} · 片段`]);
    expect(message.textContent).toContain("核对这份清单");

    const persisted: Session = JSON.parse(JSON.stringify(sent));
    await act(async () => useHub.setState({ sessions: [persisted] }));
    expect(references()).toEqual([`${name} · 片段`]);

    const unmatched = {
      ...persisted.messages[0],
      attachments: [{ ...attachment, id: "other-file" }],
    };
    await act(async () =>
      useHub.setState({
        sessions: [{ ...persisted, messages: [unmatched, ...persisted.messages.slice(1)] }],
      }),
    );
    expect(references()).toEqual([name, `${name} · 片段`]);

    const legacy: Session = JSON.parse(JSON.stringify(sent));
    delete legacy.messages[0].blocks[1].textReference!.attachment;
    await act(async () => useHub.setState({ sessions: [legacy] }));
    expect(references()).toEqual([`${name} · 片段`]);
  } finally {
    await act(async () => root.unmount());
    useHub.setState(previous, true);
    localStorage.clear();
    native.mockRestore();
    vi.unstubAllGlobals();
    container.remove();
  }
});

test("the image context menu can add the original file to the conversation alongside copy", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = useHub.getState();
  const sessionId = "image-artifact-chat";
  useHub.setState({
    activeSession: sessionId,
    sessions: [{ id: sessionId } as Session],
  });
  const name = "截图.webp";
  const path = `artifacts/${name}`;
  const data = "UklGRg==";
  const attachment = { id: "original-image", name, path, mime: "image/webp", size: 4 };
  const readAsset = vi.fn(async () => ({ data }));
  const native = vi.spyOn(bridge, "call").mockResolvedValue(attachment);
  const onDraft = vi.fn<(event: CustomEvent<PluginDraft>) => void>();
  window.addEventListener("lumo:compose", onDraft as EventListener);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const action = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".image-copy-menu [role=menuitem]")].find(
      (item) => item.textContent === name,
    );
  try {
    await act(async () =>
      root.render(
        createElement(FileReferenceMenu, {
          target: { sessionId, cwd: "/fixture", path, readAsset },
          children: createElement(ArtifactImagePreview, {
            cwd: "/fixture",
            path,
            url: "blob:preview",
            sessionId,
            revision: 0,
          }),
        }),
      ),
    );
    const image = container.querySelector("img")!;
    await act(async () => image.dispatchEvent(new Event("load")));
    await act(async () =>
      image.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      ),
    );
    expect(action("复制图片")).toBeDefined();
    expect(action("将文件添加到会话")).toBeDefined();
    await act(async () => action("将文件添加到会话")!.click());
    expect(readAsset).toHaveBeenCalledOnce();
    expect(native).toHaveBeenCalledExactlyOnceWith("import_attachment", { sessionId, name, data });
    expect(onDraft).toHaveBeenCalledOnce();
    expect(onDraft.mock.calls[0][0].detail).toMatchObject({
      sessionId,
      textReferences: [{ attachment, source: path }],
    });
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener("lumo:compose", onDraft as EventListener);
    useHub.setState(previous, true);
    native.mockRestore();
    vi.unstubAllGlobals();
    container.remove();
  }
});
