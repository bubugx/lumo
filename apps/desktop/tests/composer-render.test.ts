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

test("a replacement cancels a pending composition completion and allows subsequent IME input", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let replaceDraft: (value: string) => void;
  const change = vi.fn();
  function Composer() {
    const [draft, setDraft] = useState("");
    replaceDraft = setDraft;
    return createElement(RichEditor, {
      value: draft,
      onChange: (value) => {
        change(value);
        setDraft(value);
      },
      onSubmit: () => {},
      placeholder: "任务",
    });
  }
  try {
    await act(async () => root.render(createElement(Composer)));
    const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      view.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      view.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      replaceDraft("恢复的任务");
    });
    await act(async () => vi.advanceTimersByTimeAsync(10));
    vi.useRealTimers();
    expect(view.textContent).toBe("恢复的任务");
    expect(change).not.toHaveBeenCalled();
    await act(async () => {
      view.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      view.editor.commands.insertContentAt(view.editor.state.doc.content.size - 1, "中文");
      view.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(view.textContent).toBe("恢复的任务中文");
    expect(change).toHaveBeenLastCalledWith("恢复的任务中文");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    container.remove();
  }
});

test("chat drafts keep literal list markers alongside mentions and fenced code", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const draft = [
    '1) 核对 [@ id="role-1" label="审查员"]',
    "2) **确认**结果",
    "",
    "- 保留说明",
    "- 保留换行",
    "",
    "```text",
    "1. 原样保留",
    "2. 代码换行",
    "```",
  ].join("\n");
  try {
    await act(async () => {
      root.render(
        createElement(RichEditor, {
          value: draft,
          onChange: () => {},
          onSubmit: () => {},
          placeholder: "任务",
        }),
      );
    });
    const view = container.querySelector('[role="textbox"]')!;
    const [numbered, bulleted] = view.querySelectorAll("p");
    expect(view.querySelector("ol, ul")).toBeNull();
    expect(numbered.textContent).toBe("1) 核对 @审查员2) 确认结果");
    expect(numbered.querySelector('[data-id="role-1"]')?.textContent).toBe("@审查员");
    expect(numbered.querySelector("strong")?.textContent).toBe("确认");
    expect(numbered.querySelectorAll("br")).toHaveLength(1);
    expect(bulleted.textContent).toBe("- 保留说明- 保留换行");
    expect(bulleted.querySelectorAll("br")).toHaveLength(1);
    expect(view.querySelector("pre code")?.textContent).toBe("1. 原样保留\n2. 代码换行");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    container.remove();
  }
});

test("formatted records reopen as paragraphs and lists and submit with modified Enter", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn();
  const change = vi.fn();
  try {
    await act(async () => {
      root.render(
        createElement(RichEditor, {
          value: "**验收结果**\n\n1. 核对列表\n2. 验证回显",
          formatting: true,
          submitOnEnter: "modifier",
          onChange: change,
          onSubmit: submit,
          placeholder: "补充记录",
        }),
      );
    });
    const view = container.querySelector('[role="textbox"]') as HTMLElement & { editor: Editor };
    expect(container.querySelector("button")).toBeNull();
    expect(view.querySelector("strong")?.textContent).toBe("验收结果");
    expect([...view.querySelectorAll("ol li")].map((item) => item.textContent)).toEqual([
      "核对列表",
      "验证回显",
    ]);
    const keyDown = view.editor.options.editorProps.handleKeyDown!;
    expect(keyDown(view.editor.view, new KeyboardEvent("keydown", { key: "Enter" }))).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect(
      keyDown(view.editor.view, new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true })),
    ).toBe(true);
    expect(submit).toHaveBeenCalledOnce();
    await act(async () => view.editor.commands.insertContentAt(1, "本轮 "));
    expect(change.mock.lastCall?.[0]).toMatch(/1\. 核对列表\n2\. 验证回显/);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    container.remove();
  }
});
