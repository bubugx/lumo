import { Button as UiButton, Input as UiInput, Textarea as UiTextarea, MessageFeedback } from "@lumo/ui";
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
export function QuickStarts({
  onChoose,
}: {
  onChoose: (prompt: string) => void;
}) {
  const { items, save } = useQuickStarts();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="quick-starts" aria-label="快速开始">
      <div className="quick-starts-heading">
        <span>快速开始</span>
        <UiButton className="text-button" onClick={() => setEditing(true)}>
          <SlidersHorizontal size={13} />
          自定义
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
        <UiButton
          className="text-button quick-start-more"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : `更多提示（${items.length - 4}）`}
        </UiButton>
      )}
      {editing && (
        <Modal title="自定义快速开始" onClose={() => setEditing(false)}>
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
  const [items, setItems] = useState(() =>
    initial.map((item) => ({ ...item })),
  );
  const [selected, setSelected] = useState(initial[0]?.id || "");
  const [error, setError] = useState("");
  const current = items.find((item) => item.id === selected);
  const index = items.findIndex((item) => item.id === selected);
  const patch = (data: Partial<QuickStart>) =>
    setItems((all) =>
      all.map((item) => (item.id === selected ? { ...item, ...data } : item)),
    );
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
        点击卡片会将提示词填入输入框，你可以修改后再发送。设置保存在本机。
      </p>
      <div className="quick-start-editor">
        <div className="quick-start-list" role="group" aria-label="提示列表">
          {items.map((item) => (
            <UiButton
              type="button"
              key={item.id}
              className={item.id === selected ? "selected" : ""}
              aria-pressed={item.id === selected}
              onClick={() => setSelected(item.id)}
            >
              <Sparkles size={14} />
              <span>{item.title || "未命名提示"}</span>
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
            添加提示
          </UiButton>
        </div>
        <div className="quick-start-fields">
          {current ? (
            <>
              <label>
                标题
                <UiInput
                  aria-label="提示标题"
                  maxLength={40}
                  value={current.title}
                  onChange={(e) => patch({ title: e.target.value })}
                  placeholder="例如：检查代码变更"
                />
              </label>
              <label>
                提示词
                <UiTextarea
                  aria-label="快速开始提示词"
                  maxLength={8000}
                  rows={8}
                  value={current.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                  placeholder="描述你希望 Agent 完成的任务…"
                />
              </label>
              <div className="quick-start-edit-actions">
                <UiButton
                  type="button"
                  className="icon-button"
                  title="上移提示"
                  disabled={index <= 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUp size={15} />
                </UiButton>
                <UiButton
                  type="button"
                  className="icon-button"
                  title="下移提示"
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
                    setSelected(
                      next[Math.min(index, next.length - 1)]?.id || "",
                    );
                  }}
                >
                  <Trash2 size={14} />
                  删除提示
                </UiButton>
              </div>
            </>
          ) : (
            <div className="quick-start-empty">
              添加你常用的提示词，或恢复默认提示。
            </div>
          )}
        </div>
      </div>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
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
          恢复默认
        </UiButton>
        <UiButton type="button" className="secondary" onClick={onClose}>
          取消
        </UiButton>
        <UiButton type="submit" className="primary">
          保存
        </UiButton>
      </div>
    </form>
  );
}
