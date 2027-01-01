import { ChevronDown, ChevronUp, FileWarning, Inbox, LoaderCircle, Search } from "lucide-react";
import {
  createElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { message } from "./dom.ts";
import { uiText, useUiLocale } from "./locale.ts";
import { canAnimate, subscribeMotion } from "./motion.ts";
export { message, confirmAction } from "./dom.ts";
export function useMotion() {
  return useSyncExternalStore(subscribeMotion, canAnimate, () => false);
}
export function Button({
  className = "",
  loading = false,
  disabled,
  children,
  ...props
}: ComponentProps<"button"> & { loading?: boolean }) {
  return createElement(
    "button",
    {
      ...props,
      disabled: disabled || loading,
      "aria-busy": loading || props["aria-busy"],
      className: `lumo-button ${className}`,
    },
    loading &&
      createElement(LoaderCircle, {
        size: 14,
        className: "lumo-button-spinner",
        "aria-hidden": true,
      }),
    children,
  );
}
export function Input({ className = "", ...props }: ComponentProps<"input">) {
  return createElement("input", { ...props, className: `lumo-input ${className}` });
}

export function SearchInput({ className = "", ...props }: Omit<ComponentProps<"input">, "type">) {
  return (
    <label className={`lumo-composite-field lumo-search-input lumo-search-focus ${className}`}>
      <Search size={15} aria-hidden="true" />
      <Input {...props} type="search" className="lumo-composite-input" />
    </label>
  );
}

type InputNumberProps = Omit<
  ComponentProps<"input">,
  "type" | "min" | "max" | "step" | "value" | "defaultValue" | "onChange"
> & {
  value: number;
  min: number;
  max: number;
  onValueChange: (value: number) => void;
};

/** A bounded integer field with the native spinbutton keyboard behavior and themed steppers. */
export function InputNumber({
  className = "",
  value,
  min,
  max,
  onValueChange,
  disabled,
  readOnly,
  onFocus,
  onBlur,
  ...props
}: InputNumberProps) {
  useUiLocale();
  const [editing, setEditing] = useState<string | null>(null);
  const clamp = (next: number) => Math.max(min, Math.min(max, Math.round(next)));
  const attrs = { disabled, readOnly, min, max, step: 1 };

  function step(delta: number) {
    const next = clamp(value + delta);
    if (editing !== null) setEditing(String(next));
    if (next !== value) onValueChange(next);
  }

  return (
    <div className={`lumo-composite-field lumo-input-number ${className}`}>
      <Input
        {...props}
        {...attrs}
        type="number"
        inputMode="numeric"
        className="lumo-composite-input"
        value={editing ?? value}
        onFocus={(event) => {
          setEditing(String(value));
          onFocus?.(event);
        }}
        onChange={(event) => {
          setEditing(event.currentTarget.value);
          const next = event.currentTarget.valueAsNumber;
          if (Number.isInteger(next) && next >= min && next <= max) onValueChange(next);
        }}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          setEditing(null);
          if (Number.isFinite(next) && clamp(next) !== value) onValueChange(clamp(next));
          onBlur?.(event);
        }}
      />
      <span className="lumo-input-number-actions">
        <Button
          type="button"
          tabIndex={-1}
          aria-label={uiText("增加数值", "Increase value")}
          disabled={disabled || readOnly || value >= max}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(1)}
        >
          <ChevronUp size={12} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          tabIndex={-1}
          aria-label={uiText("减少数值", "Decrease value")}
          disabled={disabled || readOnly || value <= min}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => step(-1)}
        >
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
      </span>
    </div>
  );
}
/** Covers a positioned content region while retaining its layout. */
export function LoadingOverlay({
  children,
  indicator,
  className = "",
  ...props
}: ComponentProps<"div"> & { indicator?: ReactNode }) {
  useUiLocale();
  return createElement(
    "div",
    { ...props, role: "status", className: `lumo-loading-overlay ${className}` },
    createElement(
      "span",
      { className: "lumo-loading-overlay-content" },
      indicator,
      children === undefined ? uiText("正在加载…", "Loading…") : children,
    ),
  );
}
/** A native, keyboard-accessible checkbox with the shared visual treatment. */
export function Checkbox({ className = "", ...props }: Omit<ComponentProps<"input">, "type">) {
  return createElement("input", {
    ...props,
    type: "checkbox",
    className: `lumo-checkbox ${className}`,
  });
}
export function Textarea({ className = "", ...props }: ComponentProps<"textarea">) {
  return createElement("textarea", { ...props, className: `lumo-textarea ${className}` });
}
/** Compatibility boundary for asynchronous operation errors in existing forms. */
function feedbackText(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(feedbackText).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) return feedbackText(value.props.children);
  return "";
}
export function MessageFeedback({ children, id }: { children?: ReactNode; id?: string }) {
  const content = feedbackText(children);
  useEffect(() => {
    if (content) return message(content, "error");
  }, [content]);
  return id ? createElement("span", { id, hidden: true }, content) : null;
}
export function MessageNotice({ content, onClose }: { content: string; onClose: () => void }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!content) return;
    return message(content, "info", { onClose: () => closeRef.current() });
  }, [content]);
  return null;
}

/** Shared empty content surface. Loading and failures keep their own semantics. */
export function Empty({
  title,
  description,
  image,
  size = "default",
  children,
  className = "",
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  image?: ReactNode | false;
  size?: "default" | "compact";
}) {
  useUiLocale();
  const heading = title === undefined ? uiText("暂无内容", "No content yet") : title;
  return createElement(
    "div",
    {
      ...props,
      className: `lumo-empty${size === "compact" ? " lumo-empty--compact" : ""} ${className}`,
    },
    image !== false &&
      createElement(
        "div",
        { className: "lumo-empty-art", "aria-hidden": true },
        image ?? createElement(Inbox, { size: 30, strokeWidth: 1.5 }),
      ),
    heading && createElement("div", { className: "lumo-empty-title" }, heading),
    description && createElement("div", { className: "lumo-empty-description" }, description),
    children && createElement("div", { className: "lumo-empty-actions" }, children),
  );
}

/** Keep recovery visible while detailed errors use the shared message surface. */
export function ErrorState({
  error,
  title,
  description,
  children,
}: {
  error: string;
  title?: string;
  description?: string;
  children?: ReactNode;
}) {
  useUiLocale();
  return (
    <>
      <MessageFeedback>{error}</MessageFeedback>
      <Empty
        image={<FileWarning />}
        size="compact"
        title={title ?? uiText("暂时无法加载", "Could not load")}
        description={
          description ?? uiText("请重试，或稍后重新打开。", "Try again now or reopen this later.")
        }
      >
        {children}
      </Empty>
    </>
  );
}

/** A themed native range control retaining keyboard and ARIA slider semantics. */
export function Slider({ className = "", ...props }: Omit<ComponentProps<"input">, "type">) {
  return createElement("input", { ...props, type: "range", className: `lumo-slider ${className}` });
}
