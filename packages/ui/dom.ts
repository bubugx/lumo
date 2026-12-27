import { uiText } from "./locale-source.ts";
export { emptyMarkup } from "./empty.ts";
const dismissMessages = new WeakMap<Element, () => void>();
/** Framework independent feedback, shared by sandboxed plugins and React clients. */
export function message(
  content: string,
  type: "info" | "success" | "warning" | "error" = "info",
  {
    duration = 4500,
    container,
    onClose,
    description,
    details,
    action,
  }: {
    duration?: number;
    container?: Element;
    onClose?: () => void;
    description?: string;
    details?: string;
    action?: { label: string; onClick: () => void };
  } = {},
): () => void {
  if (!content) return () => {};
  const owner =
    container ||
    [...document.querySelectorAll("dialog[open]")].at(-1) ||
    [...document.querySelectorAll('[role="dialog"][data-state="open"]')].at(-1) ||
    document.body;
  let region = owner.querySelector(":scope > .lumo-messages");
  if (!region) {
    region = document.createElement("div");
    region.className = "lumo-messages";
    region.setAttribute("aria-label", uiText("通知", "Notifications"));
    owner.append(region);
  }
  // Coalesce identical errors during retries; keep separate operations visible.
  const existing = [...region.children].find(
    (node) => (node as HTMLElement).dataset.content === String(content),
  );
  if (existing) (dismissMessages.get(existing) || (() => existing.remove()))();
  if (!region.isConnected) owner.append(region);
  const item = document.createElement("div");
  item.className = `lumo-message lumo-message-${type}`;
  item.dataset.content = String(content);
  item.setAttribute("role", type === "error" ? "alert" : "status");
  item.setAttribute("aria-atomic", "true");
  const symbol = document.createElement("span");
  symbol.className = "lumo-message-symbol";
  symbol.setAttribute("aria-hidden", "true");
  symbol.textContent = { error: "!", success: "✓", warning: "!", info: "i" }[type] || "i";
  const text = document.createElement("span");
  text.className = "lumo-message-copy";
  text.textContent = String(content);
  if (description) {
    const hint = document.createElement("span");
    hint.className = "lumo-message-description";
    hint.textContent = description;
    text.append(hint);
  }
  if (details) {
    const disclosure = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = uiText("查看详细信息", "Show details");
    const diagnostic = document.createElement("pre");
    diagnostic.textContent = details;
    disclosure.append(summary, diagnostic);
    text.append(disclosure);
  }
  const close = document.createElement("button");
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lumo-button secondary lumo-message-action";
    button.textContent = action.label;
    button.onclick = action.onClick;
    text.append(button);
  }
  close.type = "button";
  close.className = "lumo-message-close";
  close.setAttribute("aria-label", uiText("关闭提示", "Dismiss notification"));
  close.textContent = "×";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = duration;
  let started: number | undefined;
  let closed = false;
  const dismiss = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", syncTimer);
    dismissMessages.delete(item);
    item.remove();
    if (!region.children.length) region.remove();
  };
  const closeMessage = () => {
    if (closed) return;
    dismiss();
    onClose?.();
  };
  const syncTimer = () => {
    clearTimeout(timer);
    if (started !== undefined) remaining -= performance.now() - started;
    started = undefined;
    if (
      closed ||
      duration <= 0 ||
      document.hidden ||
      item.matches(":hover") ||
      item.contains(document.activeElement) ||
      item.querySelector("details[open]")
    )
      return;
    started = performance.now();
    timer = setTimeout(closeMessage, Math.max(0, remaining));
  };
  for (const event of ["mouseenter", "mouseleave", "focusin", "focusout", "toggle"])
    item.addEventListener(event, syncTimer, true);
  if (duration > 0) document.addEventListener("visibilitychange", syncTimer);
  dismissMessages.set(item, dismiss);
  close.onclick = closeMessage;
  item.append(symbol, text, close);
  region.append(item);
  while (region.children.length > 4) {
    const first = region.firstElementChild!;
    (dismissMessages.get(first) || (() => first.remove()))();
  }
  syncTimer();
  return dismiss;
}

/** Native confirm is disabled in sandboxed plugin frames. Use an accessible dialog. */
export function confirmAction(
  content: string,
  {
    title = uiText("请确认", "Confirm action"),
    confirmText = uiText("确认", "Confirm"),
    danger = false,
  }: { title?: string; confirmText?: string; danger?: boolean } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const dialog = document.createElement("dialog");
    dialog.className = "lumo-confirm";
    const heading = document.createElement("h2");
    heading.id = `confirm-${createId()}`;
    heading.textContent = title;
    dialog.setAttribute("aria-labelledby", heading.id);
    const description = document.createElement("p");
    description.textContent = content;
    const actions = document.createElement("footer");
    const cancel = document.createElement("button");
    cancel.className = "lumo-button secondary";
    cancel.type = "button";
    cancel.textContent = uiText("取消", "Cancel");
    const accept = document.createElement("button");
    accept.className = `lumo-button primary ${danger ? "danger" : ""}`;
    accept.type = "button";
    accept.textContent = confirmText;
    const finish = (value: boolean) => {
      dialog.close();
      dialog.remove();
      (previous as HTMLElement | null)?.focus();
      resolve(value);
    };
    cancel.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish(false);
    };
    actions.append(cancel, accept);
    dialog.append(heading, description, actions);
    // Keep confirmation inside the current modal's focus and pointer scope.
    // Portalling to body would inherit Radix's pointer-events:none and trap focus outside it.
    const owner =
      previous?.closest('[role="dialog"], dialog[open]') ||
      [...document.querySelectorAll('[role="dialog"][data-state="open"], dialog[open]')].at(-1) ||
      document.body;
    owner.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

/** Adapt template based plugins without requiring a React runtime. */
export function mountControls(root: Element = document.body) {
  const sync = () =>
    root.querySelectorAll("button,input,textarea,select").forEach((element) => {
      const className = {
        BUTTON: "lumo-button",
        INPUT: "lumo-input",
        TEXTAREA: "lumo-textarea",
        SELECT: "lumo-select",
      }[element.tagName as "BUTTON" | "INPUT" | "TEXTAREA" | "SELECT"];
      element.classList.add(className);
    });
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/** randomUUID is restricted to secure contexts; opaque plugin frames may lack it. */
export function createId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
