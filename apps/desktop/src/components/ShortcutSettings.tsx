import { t as translate } from "../lib/i18n";
import { settingsMessage } from "../lib/settings-messages";
import { Button } from "@lumo/ui";
import { Pencil, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { errorText } from "../lib/bridge";
import {
  defaultShortcuts,
  formatShortcut,
  keyBinding,
  macShortcuts,
  recordAppShortcut,
  saveAppShortcuts,
  shortcutConflict,
  shortcutIds,
  shortcutKeys,
  shortcutLabels,
  useAppShortcuts,
  type ShortcutBindings,
  type ShortcutId,
} from "../lib/app-shortcuts";
import { ManagementSearch, matchesSearch } from "./ManagementSearch";
import { Modal } from "./Modal";
import "./ShortcutSettings.less";

const groups: { title: string; ids: ShortcutId[] }[] = [
  {
    get title() {
      return translate("通用", "General");
    },
    ids: ["new", "close", "search", "findMessage", "project", "settings"],
  },
  {
    get title() {
      return translate("视图", "View");
    },
    ids: ["sidebar", "tools"],
  },
];

function Keys({ binding }: { binding: string }) {
  return (
    <span className="shortcut-keys" aria-label={formatShortcut(binding)}>
      {shortcutKeys(binding).map((key, index) => (
        <kbd key={index}>{key}</kbd>
      ))}
    </span>
  );
}

function ShortcutEditor({ id, onClose }: { id: ShortcutId; onClose: () => void }) {
  const { bindings, saving } = useAppShortcuts();
  const [candidate, setCandidate] = useState(bindings[id]);
  const [error, setError] = useState("");
  const conflict = shortcutConflict(id, candidate, bindings);

  useEffect(() => {
    let active = true;
    const record = (binding: string) => {
      if (useAppShortcuts.getState().saving) return;
      setCandidate(binding);
      setError("");
    };
    void recordAppShortcut(record).catch((error) => {
      if (active) setError(errorText(error));
    });
    const capture = (event: KeyboardEvent) => {
      const binding = keyBinding(event);
      if (event.defaultPrevented || !binding) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) record(binding);
    };
    window.addEventListener("keydown", capture, true);
    return () => {
      active = false;
      window.removeEventListener("keydown", capture, true);
      void recordAppShortcut().catch(() => {});
    };
  }, []);

  async function save() {
    setError("");
    try {
      await saveAppShortcuts({ ...bindings, [id]: candidate });
      onClose();
    } catch (error) {
      setError(errorText(error));
    }
  }

  return (
    <Modal
      title={translate("编辑快捷键 · {0}", "Edit shortcut · {0}", shortcutLabels[id])}
      className="shortcut-editor"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <p className="shortcut-instruction">
        {translate(
          "按下新的组合键，需包含 {0}。",
          "Press a new key combination that includes {0}.",
          macShortcuts ? translate("⌘ 或 Control", "⌘ or Control") : "Ctrl",
        )}
      </p>
      <div className="shortcut-recording" aria-live="polite">
        <Keys binding={candidate} />
      </div>
      <div className="shortcut-editor-feedback">
        {conflict || error ? (
          <p role="alert">
            {conflict
              ? translate(
                  "此组合键已用于「{0}」。",
                  "This shortcut is already assigned to “{0}”.",
                  conflict,
                )
              : settingsMessage(error)}
          </p>
        ) : (
          <span>
            {translate("默认 ", "Default ")}
            <Keys binding={defaultShortcuts[id]} />
          </span>
        )}
        <Button
          className="text-button"
          disabled={saving || candidate === defaultShortcuts[id]}
          onClick={() => {
            setCandidate(defaultShortcuts[id]);
            setError("");
          }}
        >
          {translate("使用默认", "Use default")}
        </Button>
      </div>
      <div className="modal-actions">
        <Button className="secondary" disabled={saving} onClick={onClose}>
          {translate("取消", "Cancel")}
        </Button>
        <Button
          className="primary"
          loading={saving}
          disabled={!!conflict || candidate === bindings[id]}
          onClick={() => void save()}
        >
          {translate("保存", "Save")}
        </Button>
      </div>
    </Modal>
  );
}

export function ShortcutSettings() {
  const bindings = useAppShortcuts((state) => state.bindings);
  const saving = useAppShortcuts((state) => state.saving);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<ShortcutId>();
  const [error, setError] = useState("");
  const changed = shortcutIds.some((id) => bindings[id] !== defaultShortcuts[id]);
  const results = groups.map(({ title, ids }) => ({
    title,
    ids: ids.filter((id) =>
      matchesSearch(query, title, shortcutLabels[id], bindings[id], formatShortcut(bindings[id])),
    ),
  }));
  const showGesture = matchesSearch(
    query,
    translate("双击 Shift 全局搜索", "Double-click Shift Global Search"),
  );
  const hasResults = showGesture || results.some(({ ids }) => ids.length > 0);

  async function resetAll(bindings: ShortcutBindings) {
    setError("");
    try {
      await saveAppShortcuts(bindings);
    } catch (error) {
      setError(errorText(error));
    }
  }

  return (
    <div className="shortcut-settings">
      <div className="shortcut-toolbar">
        <ManagementSearch
          value={query}
          onChange={setQuery}
          label={translate("搜索快捷键", "Search shortcuts")}
        />
        <Button
          className="secondary"
          disabled={!changed || saving}
          onClick={() => void resetAll(defaultShortcuts)}
        >
          <RotateCcw size={14} aria-hidden="true" />
          {translate("恢复全部默认", "Restore All Defaults")}
        </Button>
      </div>
      {error && (
        <p className="shortcut-error" role="alert">
          {settingsMessage(error)}
        </p>
      )}
      {results.map(
        ({ title, ids }) =>
          ids.length > 0 && (
            <section className="shortcut-group" key={title}>
              <h2>{title}</h2>
              <ul>
                {ids.map((id) => (
                  <li className="shortcut-row" key={id}>
                    <div>
                      {shortcutLabels[id]}
                      {bindings[id] !== defaultShortcuts[id] && (
                        <span className="shortcut-default">
                          {translate("默认 ", "Default ")}
                          {formatShortcut(defaultShortcuts[id])}
                        </span>
                      )}
                    </div>
                    <Button
                      className="shortcut-edit"
                      aria-label={translate(
                        "编辑{0}快捷键，当前 {1}",
                        "Edit the shortcut for {0}, current {1}.",
                        shortcutLabels[id],
                        formatShortcut(bindings[id]),
                      )}
                      disabled={saving}
                      onClick={() => setEditing(id)}
                    >
                      <Keys binding={bindings[id]} />
                      <Pencil size={14} aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      {showGesture && (
        <section className="shortcut-group">
          <h2>{translate("内置快捷键", "Built-in shortcuts")}</h2>
          <ul>
            {showGesture && (
              <li className="shortcut-row shortcut-fixed">
                <div>{translate("全局搜索手势", "Global search gestures")}</div>
                <span className="shortcut-keys">
                  {translate("双击 ", "Double-click ")}
                  <kbd>Shift</kbd>
                </span>
              </li>
            )}
          </ul>
        </section>
      )}
      {!hasResults && (
        <p className="shortcut-empty" role="status">
          {translate("没有匹配的快捷键", "No shortcuts matching")}
        </p>
      )}
      {editing && <ShortcutEditor id={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}
