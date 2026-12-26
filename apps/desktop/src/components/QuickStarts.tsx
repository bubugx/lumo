import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bug,
  Code2,
  FileText,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  defaultQuickStarts,
  quickStartLimit,
  useQuickStarts,
  type QuickStart,
} from "../lib/quick-starts";
import { errorText, uid } from "../lib/bridge";
import { Modal } from "./Modal";

const icons = {
  requirements: FileText,
  debug: Bug,
  project: Code2,
  research: Search,
};
export function QuickStarts({ onChoose }: { onChoose: (prompt: string) => void }) {
  const { items, save } = useQuickStarts();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="quick-starts" aria-label={translate("快速开始", "Quick starts")}>
      <div className="quick-starts-heading">
        <span>{translate("快速开始", "Quick starts")}</span>
        <UiButton className="text-button" onClick={() => setEditing(true)}>
          <SlidersHorizontal size={13} />
          {translate("自定义", "Customize")}
        </UiButton>
      </div>
      <div className="quick-starts-grid">
        {(expanded ? items : items.slice(0, 4)).map((item) => {
          const Icon = icons[item.id as keyof typeof icons] || Sparkles;
          return (
            <UiButton
              key={item.id}
              className="quick-start-card"
              onClick={() => onChoose(item.prompt)}
              title={item.prompt}
            >
              <Icon size={17} />
              <span>
                <strong>{item.title}</strong>
                <small>{item.prompt.split("\n").filter(Boolean).at(-1)}</small>
              </span>
              <ArrowUpRight size={13} className="quick-start-arrow" />
            </UiButton>
          );
        })}
      </div>
      {items.length > 4 && (
        <UiButton className="text-button quick-start-more" onClick={() => setExpanded(!expanded)}>
          {expanded
            ? translate("收起", "Collapse")
            : translate("更多提示（{0}）", "More prompts ({0})", items.length - 4)}
        </UiButton>
      )}
      {editing && (
        <Modal
          title={translate("自定义快速开始", "Customize quick starts")}
          onClose={() => setEditing(false)}
        >
          <QuickStartForm
            initial={items}
            onClose={() => setEditing(false)}
            onSave={(value) => {
              save(value);
              setEditing(false);
            }}
          />
        </Modal>
      )}
    </section>
  );
}
function QuickStartForm({
  initial,
  onClose,
  onSave,
}: {
  initial: QuickStart[];
  onClose: () => void;
  onSave: (items: QuickStart[]) => void;
}) {
  const [items, setItems] = useState(() => initial.map((item) => ({ ...item })));
  const [selected, setSelected] = useState(initial[0]?.id || "");
  const [error, setError] = useState("");
  const current = items.find((item) => item.id === selected);
  const index = items.findIndex((item) => item.id === selected);
  const patch = (data: Partial<QuickStart>) =>
    setItems((all) => all.map((item) => (item.id === selected ? { ...item, ...data } : item)));
  const move = (step: number) =>
    setItems((all) => {
      const next = [...all];
      [next[index], next[index + step]] = [next[index + step], next[index]];
      return next;
    });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        try {
          onSave(items);
        } catch (e) {
          setError(errorText(e));
        }
      }}
    >
      <p className="form-note">
        {translate(
          "点击卡片会将提示词填入输入框，你可以修改后再发送。设置保存在本机。",
          "Select a card to add its prompt to the message box. You can edit it before sending. Quick starts are stored on this computer.",
        )}
      </p>
      <div className="quick-start-editor">
        <div
          className="quick-start-list"
          role="group"
          aria-label={translate("提示列表", "Prompts")}
        >
          {items.map((item) => (
            <UiButton
              type="button"
              key={item.id}
              className={item.id === selected ? "selected" : ""}
              aria-pressed={item.id === selected}
              onClick={() => setSelected(item.id)}
            >
              <Sparkles size={14} />
              <span>{item.title || translate("未命名提示", "Untitled prompt")}</span>
            </UiButton>
          ))}
          <UiButton
            type="button"
            className="quick-start-add"
            disabled={items.length >= quickStartLimit}
            onClick={() => {
              const item = { id: uid(), title: "", prompt: "" };
              setItems([...items, item]);
              setSelected(item.id);
            }}
          >
            <Plus size={14} />
            {translate("添加提示", "Add prompt")}
          </UiButton>
        </div>
        <div className="quick-start-fields">
          {current ? (
            <>
              <label>
                {translate("标题", "Title")}
                <UiInput
                  aria-label={translate("提示标题", "Prompt title")}
                  maxLength={40}
                  value={current.title}
                  onChange={(e) => patch({ title: e.target.value })}
                  placeholder={translate("例如：检查代码变更", "Example: Review code changes")}
                />
              </label>
              <label>
                {translate("提示词", "Prompt")}
                <UiTextarea
                  aria-label={translate("快速开始提示词", "Quick-start prompt")}
                  maxLength={8000}
                  rows={8}
                  value={current.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                  placeholder={translate(
                    "描述你希望 Agent 完成的任务…",
                    "Describe what you'd like the agent to do…",
                  )}
                />
              </label>
              <div className="quick-start-edit-actions">
                <UiButton
                  type="button"
                  className="icon-button"
                  title={translate("上移提示", "Move prompt up")}
                  disabled={index <= 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUp size={15} />
                </UiButton>
                <UiButton
                  type="button"
                  className="icon-button"
                  title={translate("下移提示", "Move prompt down")}
                  disabled={index >= items.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowDown size={15} />
                </UiButton>
                <UiButton
                  type="button"
                  className="text-button danger"
                  onClick={() => {
                    const next = items.filter((item) => item.id !== selected);
                    setItems(next);
                    setSelected(next[Math.min(index, next.length - 1)]?.id || "");
                  }}
                >
                  <Trash2 size={14} />
                  {translate("删除提示", "Delete prompt")}
                </UiButton>
              </div>
            </>
          ) : (
            <div className="quick-start-empty">
              {translate(
                "添加你常用的提示词，或恢复默认提示。",
                "Add your own prompts or restore the defaults.",
              )}
            </div>
          )}
        </div>
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="quick-start-footer">
        <UiButton
          type="button"
          className="text-button"
          onClick={() => {
            setItems(defaultQuickStarts.map((item) => ({ ...item })));
            setSelected(defaultQuickStarts[0].id);
            setError("");
          }}
        >
          {translate("恢复默认", "Restore defaults")}
        </UiButton>
        <UiButton type="button" className="secondary" onClick={onClose}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton type="submit" className="primary">
          {translate("保存", "Save")}
        </UiButton>
      </div>
    </form>
  );
}
