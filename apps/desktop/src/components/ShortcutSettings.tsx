import { Button } from "@lumo/ui";
import { Pencil, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { errorText } from "../lib/bridge";
import {
  defaultShortcuts,
  formatShortcut,
  globalVoiceBinding,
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
import { useVoiceSettings } from "../lib/voice";
import { ManagementSearch, matchesSearch } from "./ManagementSearch";
import { Modal } from "./Modal";
import "./ShortcutSettings.less";

const groups: { title: string; ids: ShortcutId[] }[] = [
  { title: "通用", ids: ["new", "close", "search", "findMessage", "project", "settings"] },
  { title: "视图", ids: ["sidebar", "tools"] },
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
      title={`编辑快捷键 · ${shortcutLabels[id]}`}
      className="shortcut-editor"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <p className="shortcut-instruction">
        按下新的组合键，需包含 {macShortcuts ? "⌘ 或 Control" : "Ctrl"}。
      </p>
      <div className="shortcut-recording" aria-live="polite">
        <Keys binding={candidate} />
      </div>
      <div className="shortcut-editor-feedback">
        {conflict || error ? (
          <p role="alert">{conflict ? `此组合键已用于「${conflict}」。` : error}</p>
        ) : (
          <span>
            默认 <Keys binding={defaultShortcuts[id]} />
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
          使用默认
        </Button>
      </div>
      <div className="modal-actions">
        <Button className="secondary" disabled={saving} onClick={onClose}>
          取消
        </Button>
        <Button
          className="primary"
          loading={saving}
          disabled={!!conflict || candidate === bindings[id]}
          onClick={() => void save()}
        >
          保存
        </Button>
      </div>
    </Modal>
  );
}

export function ShortcutSettings() {
  const bindings = useAppShortcuts((state) => state.bindings);
  const saving = useAppShortcuts((state) => state.saving);
  const backgroundVoice = useVoiceSettings((state) => state.settings.background);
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
  const voiceLabel = "全局语音快捷键";
  const showVoice = matchesSearch(
    query,
    voiceLabel,
    globalVoiceBinding,
    formatShortcut(globalVoiceBinding),
  );
  const showGesture = matchesSearch(query, "双击 Shift 全局搜索");
  const hasResults = showVoice || showGesture || results.some(({ ids }) => ids.length > 0);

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
        <ManagementSearch value={query} onChange={setQuery} label="搜索快捷键" />
        <Button
          className="secondary"
          disabled={!changed || saving}
          onClick={() => void resetAll(defaultShortcuts)}
        >
          <RotateCcw size={14} aria-hidden="true" />
          恢复全部默认
        </Button>
      </div>
      {error && (
        <p className="shortcut-error" role="alert">
          {error}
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
                          默认 {formatShortcut(defaultShortcuts[id])}
                        </span>
                      )}
                    </div>
                    <Button
                      className="shortcut-edit"
                      aria-label={`编辑${shortcutLabels[id]}快捷键，当前 ${formatShortcut(bindings[id])}`}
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
      {(showVoice || showGesture) && (
        <section className="shortcut-group">
          <h2>内置快捷键</h2>
          <ul>
            {showGesture && (
              <li className="shortcut-row shortcut-fixed">
                <div>全局搜索手势</div>
                <span className="shortcut-keys">
                  双击 <kbd>Shift</kbd>
                </span>
              </li>
            )}
            {showVoice && (
              <li className="shortcut-row shortcut-fixed">
                <div>
                  {voiceLabel}
                  <span className="shortcut-default">
                    {backgroundVoice ? "已开启" : "在通用设置中开启"}
                  </span>
                </div>
                <Keys binding={globalVoiceBinding} />
              </li>
            )}
          </ul>
        </section>
      )}
      {!hasResults && (
        <p className="shortcut-empty" role="status">
          没有匹配的快捷键
        </p>
      )}
      {editing && <ShortcutEditor id={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}
