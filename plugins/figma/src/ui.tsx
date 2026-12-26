import { t as tr } from "./locale.ts";
import {
  Button as UiButton,
  Input as UiInput,
  MessageFeedback,
  Textarea as UiTextarea,
} from "@lumo/ui";
import React, { forwardRef, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Select as SharedSelect } from "@lumo/ui/select";
import { Check } from "lucide-react";

// The plugin uses one compact control system in inspectors, panels and dialogs.
export const Button = forwardRef(function Button(
  {
    icon: Icon,
    label,
    children,
    active,
    className = "",
    onPointerEnter,
    onPointerLeave,
    onFocus,
    onBlur,
    onClick,
    ...rest
  }: any,
  ref,
) {
  const [tip, setTip] = useState<any>(null);
  const show = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({
      x: Math.max(8, Math.min(window.innerWidth - 220, r.left)),
      y: r.bottom + 7,
      above: r.bottom > window.innerHeight - 50,
      top: r.top,
    });
  };
  return (
    <>
      <UiButton
        ref={ref}
        type="button"
        aria-label={label}
        aria-pressed={active === undefined ? undefined : active}
        className={`${active ? "is-active " : ""}${className}`}
        onPointerEnter={(e) => {
          if (label) show(e);
          onPointerEnter?.(e);
        }}
        onPointerLeave={(e) => {
          setTip(null);
          onPointerLeave?.(e);
        }}
        onFocus={(e) => {
          if (label && e.currentTarget.matches(":focus-visible")) show(e);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setTip(null);
          onBlur?.(e);
        }}
        onClick={(e) => {
          setTip(null);
          onClick?.(e);
        }}
        {...rest}
      >
        {Icon && <Icon size={16} aria-hidden="true" />}
        {children}
      </UiButton>
      {tip &&
        label &&
        createPortal(
          <div
            role="tooltip"
            className="design-tooltip"
            style={{
              left: tip.x,
              top: tip.above ? undefined : tip.y,
              bottom: tip.above ? window.innerHeight - tip.top + 7 : undefined,
            }}
          >
            {label}
          </div>,
          document.body,
        )}
    </>
  );
});

export const Input = forwardRef(function Input(
  { type = "text", className = "", checked, onChange, ...props }: any,
  ref,
) {
  if (type === "checkbox")
    return (
      <UiButton
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={props["aria-label"]}
        className={`design-checkbox ${checked ? "checked" : ""}`}
        onClick={() => onChange?.({ target: { checked: !checked } })}
      >
        {checked && <Check size={12} />}
      </UiButton>
    );
  return (
    <UiInput
      ref={ref}
      {...props}
      type={type === "number" ? "text" : type}
      inputMode={type === "number" ? "decimal" : undefined}
      className={`design-input ${className}`}
      onChange={onChange}
    />
  );
});
export function Textarea({ className = "", ...props }: any) {
  return <UiTextarea className={`design-textarea ${className}`} {...props} />;
}
export function Select({
  value,
  onChange,
  children,
  className = "",
  "aria-label": label,
  disabled,
  ...rest
}: any) {
  const options = React.Children.toArray(children)
    .flatMap((child) =>
      React.isValidElement<{ children?: React.ReactNode }>(child) && child.type === React.Fragment
        ? React.Children.toArray(child.props.children)
        : [child],
    )
    .filter(
      React.isValidElement<{
        value?: string | number;
        children?: React.ReactNode;
        disabled?: boolean;
      }>,
    );
  return (
    <SharedSelect
      value={String(value)}
      onValueChange={(v) => onChange?.({ target: { value: v } })}
      options={options.map((o) => ({
        value: String(o.props.value),
        label: React.Children.toArray(o.props.children).join(""),
        disabled: o.props.disabled,
      }))}
      label={label || tr("选择配置", "Select configuration")}
      disabled={disabled}
      className={className}
      classes={{
        trigger: "design-select",
        menu: "design-select-menu",
        option: "design-select-option",
      }}
      {...rest}
    />
  );
}

const palette: any[] = [
  "#ffffff",
  "#182231",
  "#687385",
  "#cbd0db",
  "#5267df",
  "#bdc6ff",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#06b6d4",
  "#a855f7",
];
export function ColorInput({ label, value, onChange }: any) {
  const [open, setOpen] = useState(false),
    [draft, setDraft] = useState(value || "#000000");
  const root = useRef<any>(null),
    panel = useRef<any>(null),
    trigger = useRef<any>(null);
  const id = useId();
  const [position, setPosition] = useState<any>({ left: 8, top: 8 });
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setDraft(value || "#000000"), [value]);
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (!root.current?.contains(e.target) && !panel.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    const reposition = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (r)
        setPosition({
          left: Math.max(8, Math.min(innerWidth - 228, r.left)),
          top: Math.max(8, Math.min(innerHeight - 280, r.bottom + 6)),
        });
    };
    reposition();
    panel.current?.querySelector("input:not([type=range])")?.focus();
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", reposition);
    };
  }, [open]);
  const apply = (color) => {
    setInvalid(false);
    setDraft(color);
    if (color !== value) onChange(color);
  };
  const commit = () => {
    if (draft === "none" || /^#[\da-f]{6}([\da-f]{2})?$/i.test(draft)) apply(draft);
    else setInvalid(true);
  };
  return (
    <div ref={root} className="design-color-control">
      <UiButton
        ref={trigger}
        type="button"
        className="design-color-trigger lumo-field-trigger"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          const r = trigger.current.getBoundingClientRect();
          setPosition({
            left: Math.max(8, Math.min(innerWidth - 228, r.left)),
            top: Math.max(8, Math.min(innerHeight - 280, r.bottom + 6)),
          });
          setOpen(!open);
        }}
      >
        <span style={{ background: value === "none" ? "transparent" : value }} />
      </UiButton>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            className="design-color-panel"
            style={{ position: "fixed", left: position.left, top: position.top }}
            role="dialog"
            aria-label={tr("{0}面板", "{0} panel", label)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setOpen(false);
                trigger.current?.focus();
              }
            }}
          >
            <strong>{label}</strong>
            <div className="design-palette">
              {palette.map((c) => (
                <UiButton
                  type="button"
                  key={c}
                  style={{ background: c }}
                  aria-label={c}
                  onClick={() => apply(c)}
                />
              ))}
            </div>
            <Input
              aria-label={tr("{0}色值", "{0} color value", label)}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? id + "-error" : undefined}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setInvalid(false);
              }}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commit();
                }
              }}
            />
            {invalid && (
              <MessageFeedback id={id + "-error"}>
                {tr(
                  "请输入 #RRGGBB 或 #RRGGBBAA 色值",
                  "Enter a color value in #RRGGBB or #RRGGBBAA format.",
                )}
              </MessageFeedback>
            )}
            <div className="design-color-channels">
              {["R", "G", "B"].map((c, i) => (
                <label key={c}>
                  {c}
                  <UiInput
                    type="range"
                    min="0"
                    max="255"
                    aria-label={label + c}
                    value={parseInt(
                      (/^#[\da-f]{6}/i.test(draft) ? draft : "#000000").slice(1 + i * 2, 3 + i * 2),
                      16,
                    )}
                    onChange={(e) => {
                      const hex = /^#[\da-f]{6}/i.test(draft) ? draft : "#000000";
                      setDraft(
                        hex.slice(0, 1 + i * 2) +
                          Number(e.target.value).toString(16).padStart(2, "0") +
                          hex.slice(3 + i * 2),
                      );
                    }}
                    onPointerUp={() => apply(draft)}
                    onKeyUp={() => apply(draft)}
                  />
                </label>
              ))}
            </div>
            <UiButton type="button" onClick={() => apply("none")}>
              {tr("无填充", "No fill")}
            </UiButton>
          </div>,
          document.body,
        )}
    </div>
  );
}
