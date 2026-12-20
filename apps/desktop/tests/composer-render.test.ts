// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { RichEditor } from "@lumo/ui/rich-editor";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

test("committed drafts do not reconfigure the editor and external replacements still render", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const configure = vi.spyOn(Editor.prototype, "setOptions");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let replaceDraft: (value: string) => void;
  function Composer() {
    const [draft, setDraft] = useState("");
    replaceDraft = setDraft;
    return createElement(RichEditor, {
      value: draft,
      onChange: setDraft,
      onSubmit: () => {},
      placeholder: "任务",
    });
  }
  try {
    await act(async () => root.render(createElement(Composer)));
    const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
    expect(view?.editor).toBeInstanceOf(Editor);
    configure.mockClear();
    await act(async () => {
      view.editor.commands.insertContent("任务草稿");
    });
    expect(view.textContent).toBe("任务草稿");
    expect(configure).not.toHaveBeenCalled();

    await act(async () => replaceDraft("语音补充"));
    expect(view.textContent).toBe("语音补充");
    expect(configure).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    configure.mockRestore();
    vi.unstubAllGlobals();
    container.remove();
  }
});
