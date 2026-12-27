import { t } from "./i18n";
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
  get new() {
    return t("新建会话", "New chat");
  },
  get search() {
    return t("全局搜索", "Search everywhere");
  },
  get findMessage() {
    return t("在当前会话查找消息", "Find in current chat");
  },
  get project() {
    return t("添加项目", "Add project");
  },
  get settings() {
    return t("打开设置", "Open settings");
  },
  get sidebar() {
    return t("展开或收起会话列表", "Toggle chat sidebar");
  },
  get tools() {
    return t("展开或收起工具面板", "Toggle tools panel");
  },
  get close() {
    return t("关闭当前工具、会话或窗口", "Close active tool, chat, or window");
  },
};

const reserved = () =>
  Object.fromEntries([
    ...["A", "C", "V", "X", "Z", "Shift+Z", "S"].map((key) => [
      `${primary}+${key}`,
      t("编辑操作", "Edit command"),
    ]),
    ...(macShortcuts
      ? [
          ["Cmd+Q", t("退出 Lumo", "Quit Lumo")],
          ["Cmd+H", t("隐藏 Lumo", "Hide Lumo")],
          ["Cmd+Alt+H", t("隐藏其他应用", "Hide other apps")],
          ["Cmd+M", t("最小化窗口", "Minimize window")],
          ["Cmd+Ctrl+F", t("切换全屏", "Toggle full screen")],
          ["Ctrl+Space", t("切换输入法", "Switch input source")],
          ["Ctrl+V", t("编辑器粘贴", "Paste in editor")],
        ]
      : [["Ctrl+Y", t("重做", "Redo")]]),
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
  const reservedLabel = reserved()[binding];
  if (reservedLabel) return reservedLabel;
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
