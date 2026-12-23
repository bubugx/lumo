import { create } from "zustand";
import { call, desktop } from "./bridge";
import defaults from "./app-shortcut-defaults.json";

export type ShortcutId = keyof typeof defaults;
export type ShortcutBindings = Record<ShortcutId, string>;
export const shortcutIds = Object.keys(defaults) as ShortcutId[];
export const macShortcuts = /Mac/.test(globalThis.navigator?.platform || "");
const primary = macShortcuts ? "Cmd" : "Ctrl";
export const defaultShortcuts = Object.fromEntries(
  shortcutIds.map((id) => [id, defaults[id].replace("CmdOrCtrl", primary)]),
) as ShortcutBindings;

export const shortcutLabels: Record<ShortcutId, string> = {
  new: "新建会话",
  search: "全局搜索",
  findMessage: "在当前会话查找消息",
  project: "添加项目",
  settings: "打开设置",
  sidebar: "展开或收起会话列表",
  tools: "展开或收起工具面板",
};

export const globalVoiceBinding = `${primary}+Shift+Space`;
const reserved = Object.fromEntries([
  ...["A", "C", "V", "X", "Z", "Shift+Z", "S"].map((key) => [`${primary}+${key}`, "编辑操作"]),
  ...[
    [`${primary}+W`, "关闭窗口"],
    [globalVoiceBinding, "全局语音快捷键"],
  ],
  ...(macShortcuts
    ? [
        ["Cmd+Q", "退出 Lumo"],
        ["Cmd+H", "隐藏 Lumo"],
        ["Cmd+Alt+H", "隐藏其他应用"],
        ["Cmd+M", "最小化窗口"],
        ["Cmd+Ctrl+F", "切换全屏"],
        ["Ctrl+Space", "切换输入法"],
        ["Ctrl+V", "编辑器粘贴"],
      ]
    : [["Ctrl+Y", "重做"]]),
]);

const keyLabels: Record<string, string> = {
  Cmd: "⌘",
  Ctrl: macShortcuts ? "⌃" : "Ctrl",
  Alt: macShortcuts ? "⌥" : "Alt",
  Shift: macShortcuts ? "⇧" : "Shift",
  Space: "Space",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};
export function shortcutKeys(binding: string) {
  return binding.split("+").map((key) => keyLabels[key] ?? key);
}
export function formatShortcut(binding: string) {
  return shortcutKeys(binding).join(macShortcuts ? " " : " + ");
}

export function keyBinding(event: KeyboardEvent): string | undefined {
  if (event.isComposing || event.getModifierState("AltGraph")) return;
  if ((!event.metaKey || !macShortcuts) && !event.ctrlKey) return;
  const key =
    /^[A-Z]$/.test(event.code.slice(3)) && event.code.startsWith("Key")
      ? event.code.slice(3)
      : /^Digit[0-9]$/.test(event.code)
        ? event.code.slice(5)
        : event.code;
  const binding = [
    macShortcuts && event.metaKey && "Cmd",
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    key,
  ]
    .filter(Boolean)
    .join("+");
  if (validBinding(binding)) return binding;
}

const validKey =
  /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Minus|Equal|Backquote|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/;
function validBinding(binding: string) {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const order = macShortcuts ? ["Cmd", "Ctrl", "Alt", "Shift"] : ["Ctrl", "Alt", "Shift"];
  return (
    validKey.test(key) &&
    (parts.includes("Cmd") || parts.includes("Ctrl")) &&
    parts.join("+") === order.filter((modifier) => parts.includes(modifier)).join("+")
  );
}

function controlAlias(id: ShortcutId, binding: string) {
  if (
    macShortcuts &&
    (id === "new" || id === "search" || id === "findMessage") &&
    binding === defaultShortcuts[id]
  )
    return binding.replace("Cmd+", "Ctrl+");
}

export function shortcutConflict(id: ShortcutId, binding: string, bindings: ShortcutBindings) {
  if (reserved[binding]) return reserved[binding];
  const alias = controlAlias(id, binding);
  const other = shortcutIds.find(
    (other) =>
      other !== id &&
      (bindings[other] === binding ||
        controlAlias(other, bindings[other]) === binding ||
        bindings[other] === alias),
  );
  return other ? shortcutLabels[other] : undefined;
}

export function shortcutCommand(binding: string, bindings: ShortcutBindings) {
  return shortcutIds.find(
    (id) => bindings[id] === binding || controlAlias(id, bindings[id]) === binding,
  );
}

const storageKey = "lumo.shortcuts";
function readShortcuts(): ShortcutBindings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    const bindings = { ...defaultShortcuts };
    for (const id of shortcutIds) {
      if (typeof saved?.[id] === "string" && validBinding(saved[id])) bindings[id] = saved[id];
    }
    // Older versions could assign the new default to a different command.
    if (!saved?.findMessage && shortcutConflict("findMessage", bindings.findMessage, bindings)) {
      const alternatives = [
        `${primary}+Shift+F`,
        ...Array.from({ length: 12 }, (_, index) => `${primary}+Shift+F${index + 1}`),
      ];
      bindings.findMessage =
        alternatives.find((binding) => !shortcutConflict("findMessage", binding, bindings)) ??
        defaultShortcuts.findMessage;
    }
    if (shortcutIds.every((id) => !shortcutConflict(id, bindings[id], bindings))) return bindings;
  } catch {
    // Start with defaults if browser storage is unavailable.
  }
  return { ...defaultShortcuts };
}

type Recording = (binding: string) => void;
export const useAppShortcuts = create<{
  bindings: ShortcutBindings;
  recording?: Recording;
  saving: boolean;
}>(() => ({ bindings: readShortcuts(), saving: false }));

export function syncAppShortcuts(bindings = useAppShortcuts.getState().bindings) {
  return desktop ? call("set_app_shortcuts", { bindings }) : Promise.resolve();
}

export async function saveAppShortcuts(bindings: ShortcutBindings) {
  const { saving, bindings: previous } = useAppShortcuts.getState();
  if (saving) return;
  useAppShortcuts.setState({ saving: true });
  try {
    await syncAppShortcuts(bindings);
    try {
      localStorage.setItem(storageKey, JSON.stringify(bindings));
    } catch (error) {
      await syncAppShortcuts(previous);
      throw error;
    }
    useAppShortcuts.setState({ bindings });
  } finally {
    useAppShortcuts.setState({ saving: false });
  }
}

export function recordAppShortcut(recording?: Recording) {
  useAppShortcuts.setState({ recording });
  return desktop && macShortcuts
    ? call("set_app_shortcut_recording", { recording: !!recording })
    : Promise.resolve();
}
