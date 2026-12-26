import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useRef, useState } from "react";
import { ArrowUpRight, ImagePlus, SlidersHorizontal } from "lucide-react";
import {
  defaultQuickStarts,
  getQuickStartIcon,
  isQuickStartImage,
  isQuickStartPreset,
  quickStartIcons,
  useQuickStarts,
  type QuickStart,
} from "../lib/quick-starts";
import { errorText, uid } from "../lib/bridge";
import { avatarFromFile } from "./Avatar";
import { Modal } from "./Modal";
import { QuickStartIcon } from "./QuickStartIcon";
import { QuickStartList } from "./QuickStartList";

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
        {(expanded ? items : items.slice(0, 4)).map((item) => (
          <UiButton
            key={item.id}
            className="quick-start-card"
            onClick={() => onChoose(item.prompt)}
            title={item.prompt}
          >
            <QuickStartIcon value={getQuickStartIcon(item)} size={17} />
            <span>
              <strong>{item.title}</strong>
              <small>{item.prompt.split("\n").filter(Boolean).at(-1)}</small>
            </span>
            <ArrowUpRight size={13} className="quick-start-arrow" aria-hidden="true" />
          </UiButton>
        ))}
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
          className="quick-start-modal"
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
  const [uploading, setUploading] = useState(false);
  const [iconError, setIconError] = useState<{ id: string; message: string }>();
  const iconInput = useRef<HTMLInputElement>(null);
  const current = items.find((item) => item.id === selected);
  const icon = current ? getQuickStartIcon(current) : "";
  const customIcon = !!icon && !isQuickStartPreset(icon);
  const patch = (data: Partial<QuickStart>, id = selected) =>
    setItems((all) => all.map((item) => (item.id === id ? { ...item, ...data } : item)));
  const move = (from: number, to: number) =>
    setItems((all) => {
      const next = [...all];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  function remove(id: string) {
    const index = items.findIndex((item) => item.id === id);
    const next = items.filter((item) => item.id !== id);
    setItems(next);
    if (id === selected) setSelected(next[Math.min(index, next.length - 1)]?.id || "");
  }

  async function uploadIcon(file: File, id: string) {
    setUploading(true);
    setIconError(undefined);
    const invalidImage = translate("无法读取图标图片。", "Could not read the icon image.");
    try {
      const image = await avatarFromFile(file, "contain");
      if (!isQuickStartImage(image)) throw Error(invalidImage);
      patch({ icon: image }, id);
    } catch (error) {
      setIconError({
        id,
        message: error instanceof DOMException ? invalidImage : errorText(error),
      });
    } finally {
      setUploading(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (uploading) return;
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
        <QuickStartList
          items={items}
          selected={selected}
          onSelect={setSelected}
          onReorder={move}
          onDelete={remove}
          onAdd={() => {
            const item = { id: uid(), title: "", prompt: "" };
            setItems([...items, item]);
            setSelected(item.id);
          }}
        />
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
              <fieldset className="quick-start-icon-picker">
                <legend>{translate("图标", "Icon")}</legend>
                <div className="quick-start-icon-options">
                  {Object.entries(quickStartIcons).map(([value, preset]) => {
                    const label = preset.label();
                    return (
                      <UiButton
                        type="button"
                        key={value}
                        title={label}
                        aria-label={label}
                        aria-pressed={icon === value}
                        disabled={uploading}
                        onClick={() => {
                          setIconError(undefined);
                          patch({ icon: value });
                        }}
                      >
                        <QuickStartIcon value={value} size={16} />
                      </UiButton>
                    );
                  })}
                  <UiButton
                    type="button"
                    className="quick-start-upload-icon"
                    data-custom={customIcon || undefined}
                    loading={uploading}
                    onClick={() => iconInput.current?.click()}
                  >
                    {!uploading &&
                      (customIcon ? (
                        <QuickStartIcon value={icon} size={16} />
                      ) : (
                        <ImagePlus size={15} aria-hidden="true" />
                      ))}
                    {customIcon
                      ? translate("更换图片", "Replace image")
                      : translate("上传图片", "Upload image")}
                  </UiButton>
                </div>
                <input
                  ref={iconInput}
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file && !uploading) void uploadIcon(file, current.id);
                  }}
                />
                {iconError?.id === current.id && (
                  <MessageFeedback>{iconError.message}</MessageFeedback>
                )}
              </fieldset>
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
          disabled={uploading}
          onClick={() => {
            setItems(defaultQuickStarts.map((item) => ({ ...item })));
            setSelected(defaultQuickStarts[0].id);
            setError("");
            setIconError(undefined);
          }}
        >
          {translate("恢复默认", "Restore defaults")}
        </UiButton>
        <UiButton type="button" className="secondary" onClick={onClose}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton type="submit" className="primary" disabled={uploading}>
          {translate("保存", "Save")}
        </UiButton>
      </div>
    </form>
  );
}
