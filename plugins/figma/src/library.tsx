import { t as tr } from "./locale.ts";
import { MessageFeedback, Empty } from "@lumo/ui";
import { Button as UiButton } from "@lumo/ui";
import React, { useState } from "react";
import {
  Plus,
  Upload,
  Pencil,
  Trash2,
  Diamond,
  Image as ImageIcon,
  PenTool,
  Square,
  Type,
  Component,
  Palette,
} from "lucide-react";
import { Button, Input, Select, ColorInput } from "./ui.tsx";
import type { DesignDocument } from "./document.ts";
import { tokenApplyProps } from "./document.ts";
import { exportSvg } from "./formats.ts";

export function TokenPanel({
  doc,
  selected,
  selection,
  target,
  setTarget,
  onEdit,
  onRemove,
  onApply,
  onImport,
}: any) {
  return (
    <section className="token-list">
      <header>
        <strong>{tr("设计样式", "Design styles")}</strong>
        <div className="tool-group">
          <Button
            icon={Upload}
            label={tr("导入设计令牌 JSON（可选）", "Import design tokens JSON (optional)")}
            onClick={onImport}
          />
          <Button
            icon={Plus}
            label={tr("新增设计样式", "New design style")}
            onClick={() => onEdit(null)}
          />
        </div>
      </header>
      <p className="panel-hint">
        {tr(
          "在这里添加颜色、尺寸和文字样式，选中画布图层后即可应用。",
          "Add color, size, and text styles here. Select a layer to apply them.",
        )}
      </p>
      <UiButton className="library-add" onClick={() => onEdit(null)}>
        <Plus size={14} />
        {tr("添加样式", "Add style")}
      </UiButton>
      <label className="select-property">
        {tr("应用数值到", "Apply size to")}
        <Select
          aria-label={tr("尺寸样式应用属性", "Size style property")}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="fill">{tr("圆角", "Corner radius")}</option>
          <option value="gap">{tr("布局间距", "Layout gap")}</option>
          <option value="padding">{tr("内边距", "Padding")}</option>
          <option value="width">{tr("宽度", "Width")}</option>
          <option value="height">{tr("高度", "Height")}</option>
        </Select>
      </label>
      {doc.tokens.map((t, i) => (
        <div className="library-row" key={i}>
          <UiButton
            className="token-row"
            aria-label={tr("应用样式 {0}", "Apply style {0}", t.name)}
            disabled={!selection.length || !tokenApplyProps(t, target)}
            onClick={() => onApply(t)}
          >
            <span
              className="token-swatch"
              style={{ background: tokenApplyProps(t)?.fill || "var(--soft)" }}
            >
              {t.type === "typography" ? "Aa" : t.type !== "color" ? "#" : ""}
            </span>
            <span>
              {t.name}
              <small>
                {t.type === "typography"
                  ? `${t.value.fontFamily} · ${t.value.fontSize}`
                  : typeof t.value === "object"
                    ? JSON.stringify(t.value)
                    : String(t.value)}
              </small>
            </span>
          </UiButton>
          <Button
            icon={Pencil}
            label={tr("编辑样式 {0}", "Edit style {0}", t.name)}
            onClick={() => onEdit(i)}
          />
          <Button
            icon={Trash2}
            label={tr("删除样式 {0}", "Delete style {0}", t.name)}
            onClick={() => onRemove(i)}
          />
        </div>
      ))}
      {!doc.tokens.length && (
        <Empty
          image={<Palette />}
          size="compact"
          title={tr("暂无设计样式", "No design styles yet")}
          description={tr(
            "添加样式，或从选中图层保存。",
            "Add a style or save one from the selected layer.",
          )}
        />
      )}
      {selected && (
        <UiButton className="library-add" onClick={() => onEdit(null, true)}>
          {tr("从选中图层保存样式", "Save style from selected layer")}
        </UiButton>
      )}
    </section>
  );
}
export function TokenEditor({ initial, tokens, onSave, onCancel, busy }: any) {
  const [name, setName] = useState(initial.name || ""),
    [type, setType] = useState(initial.type || "color"),
    [value, setValue] = useState(initial.value ?? "#5267df"),
    [error, setError] = useState("");
  const typography =
    typeof value === "object"
      ? value
      : { fontFamily: "Inter", fontSize: 24, fontWeight: 400, lineHeight: 1.2 };
  return (
    <form
      className="token-editor"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          if (
            !/^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u.test(name.trim()) ||
            name.split(".").some((x) => ["__proto__", "constructor", "prototype"].includes(x))
          )
            throw Error(
              tr(
                "请输入有效名称，可用点号分组，如 color.brand",
                "Enter a valid name. Use dots to group styles, as in color.brand.",
              ),
            );
          if (tokens.some((t) => t.name === name.trim() && t !== initial))
            throw Error(tr("此样式名称已存在", "A style with this name already exists."));
          const parsed =
            type === "dimension" ? Number(value) : type === "typography" ? typography : value;
          if (
            type === "dimension" &&
            (!String(value).trim() || !Number.isFinite(parsed) || parsed < 0)
          )
            throw Error(tr("尺寸需要为非负数", "Size must be zero or greater."));
          if (type === "color" && !/^#[\da-f]{6}([\da-f]{2})?$/i.test(parsed))
            throw Error(tr("请输入 6 或 8 位 HEX 色值", "Enter a 6- or 8-digit hex color code."));
          if (
            type === "typography" &&
            (!parsed.fontFamily?.trim() ||
              ![parsed.fontSize, parsed.fontWeight, parsed.lineHeight].every(
                (v) => Number.isFinite(+v) && +v > 0,
              ))
          )
            throw Error(
              tr(
                "请填写有效字体、字号、字重和行高",
                "Enter a valid font, size, weight, and line height.",
              ),
            );
          await onSave({ name: name.trim(), type, value: parsed });
        } catch (err) {
          setError(err.message);
        }
      }}
    >
      <label>
        {tr("名称", "Name")}
        <Input
          aria-label={tr("样式名称", "Style name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="color.brand"
          autoFocus
        />
      </label>
      <label>
        {tr("类型", "Type")}
        <Select
          aria-label={tr("样式类型", "Style type")}
          value={type}
          onChange={(e) => {
            setType(e.target.value);
            setValue(
              e.target.value === "color"
                ? "#5267df"
                : e.target.value === "dimension"
                  ? 8
                  : { fontFamily: "Inter", fontSize: 24, fontWeight: 400, lineHeight: 1.2 },
            );
          }}
        >
          <option value="color">{tr("颜色", "Color")}</option>
          <option value="dimension">{tr("尺寸", "Size")}</option>
          <option value="typography">{tr("文字", "Text")}</option>
        </Select>
      </label>
      {type === "color" ? (
        <label className="token-color-value">
          {tr("颜色", "Color")}
          <ColorInput label={tr("样式颜色", "Style color")} value={value} onChange={setValue} />
          <Input
            aria-label={tr("样式色值", "Style color value")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      ) : type === "dimension" ? (
        <label>
          {tr("像素值", "Pixel value")}
          <Input
            type="number"
            aria-label={tr("样式尺寸值", "Style size")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      ) : (
        <div className="property-grid">
          {(
            [
              [tr("字体", "Font family"), "fontFamily"],
              [tr("字号", "Font size"), "fontSize"],
              [tr("字重", "Font weight"), "fontWeight"],
              [tr("行高", "Line height"), "lineHeight"],
            ] as const
          ).map(([label, key]) => (
            <label key={key}>
              {label}
              <Input
                aria-label={tr("样式{0}", "Style {0}", label)}
                value={typography[key]}
                onChange={(e) =>
                  setValue({
                    ...typography,
                    [key]: key === "fontFamily" ? e.target.value : +e.target.value,
                  })
                }
              />
            </label>
          ))}
        </div>
      )}
      <div
        className="style-live-preview"
        style={
          type === "color"
            ? { background: value }
            : type === "typography"
              ? { ...typography, fontSize: Math.min(48, +typography.fontSize) }
              : { borderRadius: Math.min(60, +value) }
        }
      >
        {type === "typography"
          ? tr("设计，让想法成形 Aa", "Give your ideas shape Aa")
          : type === "dimension"
            ? `${value} px`
            : ""}
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="dialog-actions">
        <UiButton type="button" onClick={onCancel}>
          {tr("取消", "Cancel")}
        </UiButton>
        <UiButton className="primary" disabled={busy} type="submit">
          {tr("保存样式", "Save style")}
        </UiButton>
      </div>
    </form>
  );
}
export function nodeThumbnail(doc, node) {
  const page = doc.pageIds[0],
    d: Record<string, any> = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [page]: { ...doc.nodes[page], children: [node.id] },
        [node.id]: { ...node, x: 0, y: 0, rotation: 0 },
      },
    };
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(exportSvg(d, page))}`;
}
const vectorShapes = [
  {
    label: ["星形", "Star"],
    path: "M 50 0 L 62 35 L 100 38 L 70 62 L 80 100 L 50 78 L 20 100 L 30 62 L 0 38 L 38 35 Z",
  },
  { label: ["心形", "Heart"], path: "M 50 90 C -25 40 0 -10 50 25 C 100 -10 125 40 50 90 Z" },
  { label: ["箭头", "Arrow"], path: "M 0 35 L 60 35 L 60 10 L 100 50 L 60 90 L 60 65 L 0 65 Z" },
] as const;
export function ResourcePanel({
  doc,
  selected,
  onComponent,
  onDuplicate,
  onInsert,
  onVector,
  onSvg,
  onImage,
  onAsset,
}: any) {
  const components = Object.values(doc.nodes as DesignDocument["nodes"]).filter(
    (n) => n.type === "COMPONENT",
  );
  return (
    <section className="component-list">
      <header>
        <strong>{tr("形状与图形", "Shapes and vectors")}</strong>
        <Button
          icon={PenTool}
          label={tr("粘贴 SVG 源码到画布", "Paste SVG into canvas")}
          onClick={onSvg}
        />
      </header>
      <div className="resource-grid">
        {(
          [
            [Square, tr("矩形", "Rectangle"), "RECTANGLE"],
            [Component, tr("椭圆", "Ellipse"), "ELLIPSE"],
            [Type, tr("文字", "Text"), "TEXT"],
          ] as const
        ).map(([Icon, name, type]) => (
          <UiButton key={type} className="resource-tile" onClick={() => onInsert(type)}>
            <Icon size={24} />
            <span>{name}</span>
          </UiButton>
        ))}
        {vectorShapes.map(({ label, path }) => {
          const name = tr(label[0], label[1]);
          return (
            <UiButton className="resource-tile" key={path} onClick={() => onVector({ name, path })}>
              <svg viewBox="-12 -12 124 124" width="30" height="30">
                <path d={path} fill="currentColor" />
              </svg>
              <span>{name}</span>
            </UiButton>
          );
        })}
      </div>
      <p className="panel-hint">
        {tr(
          "点击插入画布。钢笔工具可绘制路径，双击矢量图形可编辑锚点。",
          "Click to place a shape. Draw paths with the Pen tool or double-click a vector to edit its anchor points.",
        )}
      </p>
      <header>
        <strong>{tr("可复用组件", "Reusable components")}</strong>
        <Button
          icon={Diamond}
          label={tr("把选中画框或分组保存为组件", "Save selected frame or group as a component")}
          disabled={!selected || !["FRAME", "GROUP"].includes(selected.type)}
          onClick={onComponent}
        />
      </header>
      {components.map((n) => (
        <UiButton className="component-card" key={n.id} onClick={() => onDuplicate(n)}>
          <img alt={n.name} src={nodeThumbnail(doc, n)} />
          <span>{n.name}</span>
          <small>{tr("点击插入独立副本", "Click to insert a separate copy")}</small>
        </UiButton>
      ))}
      {!components.length && (
        <Empty
          image={<Diamond />}
          size="compact"
          title={tr("暂无组件", "No components yet")}
          description={tr(
            "选中画框或分组，保存为组件后即可复用。",
            "Select a frame or group and save it as a reusable component.",
          )}
        />
      )}
      <header>
        <strong>{tr("图片素材", "Image assets")}</strong>
        <Button
          icon={Plus}
          label={tr("添加图片到当前画布与资源库", "Add an image to the canvas and asset library")}
          onClick={onImage}
        />
      </header>
      <div className="resource-grid">
        {Object.entries(doc.assets as DesignDocument["assets"]).map(([id, a]) => (
          <UiButton
            key={id}
            className="resource-tile"
            aria-label={tr("插入图片 {0}", "Insert image {0}", id)}
            onClick={() => onAsset(id)}
          >
            <img
              alt={tr("图片素材预览", "Image asset preview")}
              src={`data:${a.mime};base64,${a.data}`}
            />
            <span>{tr("插入图片", "Insert image")}</span>
          </UiButton>
        ))}
      </div>
      {!Object.keys(doc.assets).length && (
        <UiButton className="library-add" onClick={onImage}>
          <ImageIcon size={14} />
          {tr("添加图片", "Add image")}
        </UiButton>
      )}
    </section>
  );
}
