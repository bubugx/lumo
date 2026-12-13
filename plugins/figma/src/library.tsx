import { MessageFeedback,  Empty } from "@lumo/ui";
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
        <strong>设计样式</strong>
        <div className="tool-group">
          <Button icon={Upload} label="导入设计令牌 JSON（可选）" onClick={onImport} />
          <Button icon={Plus} label="新增设计样式" onClick={() => onEdit(null)} />
        </div>
      </header>
      <p className="panel-hint">在这里添加颜色、尺寸和文字样式，选中画布图层后即可应用。</p>
      <UiButton className="library-add" onClick={() => onEdit(null)}>
        <Plus size={14} />
        添加样式
      </UiButton>
      <label className="select-property">
        应用数值到
        <Select
          aria-label="尺寸样式应用属性"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="fill">圆角</option>
          <option value="gap">布局间距</option>
          <option value="padding">内边距</option>
          <option value="width">宽度</option>
          <option value="height">高度</option>
        </Select>
      </label>
      {doc.tokens.map((t, i) => (
        <div className="library-row" key={i}>
          <UiButton
            className="token-row"
            aria-label={`应用样式 ${t.name}`}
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
          <Button icon={Pencil} label={`编辑样式 ${t.name}`} onClick={() => onEdit(i)} />
          <Button icon={Trash2} label={`删除样式 ${t.name}`} onClick={() => onRemove(i)} />
        </div>
      ))}
      {!doc.tokens.length && (
        <Empty
          image={<Palette />}
          size="compact"
          title="暂无设计样式"
          description="添加样式，或从选中图层保存。"
        />
      )}
      {selected && (
        <UiButton className="library-add" onClick={() => onEdit(null, true)}>
          从选中图层保存样式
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
            throw Error("请输入有效名称，可用点号分组，如 color.brand");
          if (tokens.some((t) => t.name === name.trim() && t !== initial))
            throw Error("此样式名称已存在");
          const parsed =
            type === "dimension" ? Number(value) : type === "typography" ? typography : value;
          if (
            type === "dimension" &&
            (!String(value).trim() || !Number.isFinite(parsed) || parsed < 0)
          )
            throw Error("尺寸需要为非负数");
          if (type === "color" && !/^#[\da-f]{6}([\da-f]{2})?$/i.test(parsed))
            throw Error("请输入 6 或 8 位 HEX 色值");
          if (
            type === "typography" &&
            (!parsed.fontFamily?.trim() ||
              ![parsed.fontSize, parsed.fontWeight, parsed.lineHeight].every(
                (v) => Number.isFinite(+v) && +v > 0,
              ))
          )
            throw Error("请填写有效字体、字号、字重和行高");
          await onSave({ name: name.trim(), type, value: parsed });
        } catch (err) {
          setError(err.message);
        }
      }}
    >
      <label>
        名称
        <Input
          aria-label="样式名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="color.brand"
          autoFocus
        />
      </label>
      <label>
        类型
        <Select
          aria-label="样式类型"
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
          <option value="color">颜色</option>
          <option value="dimension">尺寸</option>
          <option value="typography">文字</option>
        </Select>
      </label>
      {type === "color" ? (
        <label className="token-color-value">
          颜色
          <ColorInput label="样式颜色" value={value} onChange={setValue} />
          <Input aria-label="样式色值" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      ) : type === "dimension" ? (
        <label>
          像素值
          <Input
            type="number"
            aria-label="样式尺寸值"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      ) : (
        <div className="property-grid">
          {(
            [
              ["字体", "fontFamily"],
              ["字号", "fontSize"],
              ["字重", "fontWeight"],
              ["行高", "lineHeight"],
            ] as const
          ).map(([label, key]) => (
            <label key={key}>
              {label}
              <Input
                aria-label={`样式${label}`}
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
        {type === "typography" ? "设计，让想法成形 Aa" : type === "dimension" ? `${value} px` : ""}
      </div>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
      <div className="dialog-actions">
        <UiButton type="button" onClick={onCancel}>
          取消
        </UiButton>
        <UiButton className="primary" disabled={busy} type="submit">
          保存样式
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
export const vectorShapes: any[] = [
  {
    name: "星形",
    path: "M 50 0 L 62 35 L 100 38 L 70 62 L 80 100 L 50 78 L 20 100 L 30 62 L 0 38 L 38 35 Z",
  },
  { name: "心形", path: "M 50 90 C -25 40 0 -10 50 25 C 100 -10 125 40 50 90 Z" },
  { name: "箭头", path: "M 0 35 L 60 35 L 60 10 L 100 50 L 60 90 L 60 65 L 0 65 Z" },
];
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
        <strong>形状与图形</strong>
        <Button icon={PenTool} label="粘贴 SVG 源码到画布" onClick={onSvg} />
      </header>
      <div className="resource-grid">
        {(
          [
            [Square, "矩形", "RECTANGLE"],
            [Component, "椭圆", "ELLIPSE"],
            [Type, "文字", "TEXT"],
          ] as const
        ).map(([Icon, name, type]) => (
          <UiButton key={type} className="resource-tile" onClick={() => onInsert(type)}>
            <Icon size={24} />
            <span>{name}</span>
          </UiButton>
        ))}
        {vectorShapes.map((v) => (
          <UiButton className="resource-tile" key={v.name} onClick={() => onVector(v)}>
            <svg viewBox="-12 -12 124 124" width="30" height="30">
              <path d={v.path} fill="currentColor" />
            </svg>
            <span>{v.name}</span>
          </UiButton>
        ))}
      </div>
      <p className="panel-hint">点击插入画布。钢笔工具可绘制路径，双击矢量图形可编辑锚点。</p>
      <header>
        <strong>可复用组件</strong>
        <Button
          icon={Diamond}
          label="把选中画框或分组保存为组件"
          disabled={!selected || !["FRAME", "GROUP"].includes(selected.type)}
          onClick={onComponent}
        />
      </header>
      {components.map((n) => (
        <UiButton className="component-card" key={n.id} onClick={() => onDuplicate(n)}>
          <img alt={n.name} src={nodeThumbnail(doc, n)} />
          <span>{n.name}</span>
          <small>点击插入独立副本</small>
        </UiButton>
      ))}
      {!components.length && (
        <Empty
          image={<Diamond />}
          size="compact"
          title="暂无组件"
          description="选中画框或分组，保存为组件后即可复用。"
        />
      )}
      <header>
        <strong>图片素材</strong>
        <Button icon={Plus} label="添加图片到当前画布与资源库" onClick={onImage} />
      </header>
      <div className="resource-grid">
        {Object.entries(doc.assets as DesignDocument["assets"]).map(([id, a]) => (
          <UiButton
            key={id}
            className="resource-tile"
            aria-label={`插入图片 ${id}`}
            onClick={() => onAsset(id)}
          >
            <img alt="图片素材预览" src={`data:${a.mime};base64,${a.data}`} />
            <span>插入图片</span>
          </UiButton>
        ))}
      </div>
      {!Object.keys(doc.assets).length && (
        <UiButton className="library-add" onClick={onImage}>
          <ImageIcon size={14} />
          添加图片
        </UiButton>
      )}
    </section>
  );
}
