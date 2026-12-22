(() => {
  if (window.__lumoPicker) return;
  let active = false,
    host,
    box,
    label,
    target,
    selected,
    card,
    input,
    selection;
  const setTheme = (theme?: BrowserPickerTheme | null) => {
    if (!host) return;
    const dark = theme
      ? theme.scheme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;
    host.style.colorScheme = dark ? "dark" : "light";
    const defaults = {
      surface: dark ? "#242424" : "#fff",
      soft: dark ? "#202020" : "#fafafa",
      hover: dark ? "#303030" : "#f5f5f5",
      border: dark ? "#3c3c3c" : "#e8e8e8",
      "input-border": dark ? "#555" : "#d6d6d6",
      text: dark ? "#eee" : "#272727",
      muted: dark ? "#b3b3b3" : "#666",
      accent: dark ? "#e1e1e1" : "#555",
      "on-accent": dark ? "#202020" : "#fff",
      link: dark ? "#9cbde2" : "#3f6484",
    };
    for (const [name, color] of Object.entries(defaults))
      host.style.setProperty(`--picker-${name}`, theme?.colors[name] || color);
  };
  const report = (scheme, payload) => {
    window.__lumoBrowserEvents?.report(scheme, payload);
  };
  const selector = (el) => {
    const parts = [];
    while (el && el.nodeType === 1 && parts.length < 5) {
      let part = el.tagName.toLowerCase();
      if (el.id) {
        parts.unshift(`${part}#${CSS.escape(el.id)}`);
        break;
      }
      const parent = el.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((n) => n.tagName === el.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(el) + 1})`;
      }
      parts.unshift(part);
      el = parent;
    }
    return parts.join(" > ");
  };
  const position = () => {
    if (!active || !target || !box) return;
    const r = target.getBoundingClientRect();
    Object.assign(box.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    label.textContent = `${selector(target)} · ${Math.round(r.width)} × ${Math.round(r.height)}`;
    Object.assign(label.style, {
      left: `${Math.max(4, Math.min(r.left, innerWidth - 240))}px`,
      top: `${r.top > 30 ? r.top - 27 : r.bottom + 4}px`,
    });
    if (selected && card) {
      const height = card.getBoundingClientRect().height;
      const top = r.top >= height + 12 ? r.top - height - 8 : r.bottom + 8;
      Object.assign(card.style, {
        left: `${Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8))}px`,
        top: `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`,
      });
      label.hidden = true;
    }
  };
  const cancel = () => {
    setActive(false);
    report("lumo-cancel", {});
  };
  const submit = () => {
    if (!selection) return;
    const payload = { ...selection, annotation: input.value.trim().slice(0, 4000) };
    setActive(false);
    report("lumo-pick", payload);
  };
  const setActive = (value: boolean, theme?: BrowserPickerTheme | null) => {
    active = value;
    if (!active) {
      host?.remove();
      host = box = label = card = input = null;
      target = selected = selection = null;
      return;
    }
    if (!document.documentElement) return;
    if (host) {
      setTheme(theme);
      return;
    }
    host = document.createElement("div");
    host.setAttribute("data-lumo-picker", "");
    host.style.cssText =
      "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    setTheme(theme);
    const shadow = host.attachShadow({ mode: "closed" });
    // CSSOM declarations keep the shadow UI styled even when the page blocks <style> tags.
    box = document.createElement("div");
    box.style.cssText =
      "position:fixed;box-sizing:border-box;border:2px solid var(--picker-link);background:color-mix(in srgb,var(--picker-link) 10%,transparent);border-radius:3px;pointer-events:none;";
    label = document.createElement("div");
    label.style.cssText =
      "position:fixed;background:var(--picker-accent);color:var(--picker-on-accent);padding:4px 7px;border-radius:4px;font:11px/1.4 -apple-system,sans-serif;max-width:min(340px,calc(100vw - 16px));overflow:hidden;white-space:nowrap;text-overflow:ellipsis;";
    box.hidden = label.hidden = true;
    shadow.append(box, label);
    document.documentElement.append(host);
  };
  window.__lumoPicker = { setActive, setTheme };
  document.addEventListener(
    "pointermove",
    (e) => {
      if (!host || selected || !(e.target instanceof Element) || e.composedPath().includes(host))
        return;
      target = e.target;
      box.hidden = label.hidden = false;
      position();
    },
    true,
  );
  document.addEventListener(
    "click",
    (e) => {
      if (!host || !(e.target instanceof Element) || e.composedPath().includes(host)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (selected) return;
      const el = e.target,
        r = el.getBoundingClientRect();
      const copy = el.cloneNode(true) as Element;
      copy.querySelectorAll("script,style,input,textarea").forEach((n) => n.remove());
      if (copy.matches("input,textarea")) {
        copy.removeAttribute("value");
        copy.textContent = "";
      }
      selection = {
        url: location.href,
        title: document.title,
        selector: selector(el),
        tag: el.tagName.toLowerCase(),
        text: (el.matches("input,textarea") ? "" : copy.textContent || "").trim().slice(0, 1200),
        html: copy.outerHTML.slice(0, 5000),
        bounds: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
      target = selected = el;
      box.hidden = false;
      card = document.createElement("div");
      card.className = "annotation";
      Object.assign(card.style, {
        position: "fixed",
        boxSizing: "border-box",
        width: "min(350px, calc(100vw - 16px))",
        maxHeight: "calc(100vh - 16px)",
        overflow: "auto",
        background: "var(--picker-surface)",
        color: "var(--picker-text)",
        border: "1px solid var(--picker-border)",
        borderRadius: "12px",
        padding: "12px",
        boxShadow: "0 6px 24px #0003",
        pointerEvents: "auto",
        font: "13px/1.5 -apple-system, BlinkMacSystemFont, sans-serif",
      });
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-label", "节点标注");
      const heading = document.createElement("div");
      heading.className = "heading";
      heading.style.cssText =
        "font-size:12px;color:var(--picker-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:8px;";
      heading.textContent = selection.selector;
      const textarea = document.createElement("textarea");
      input = textarea;
      textarea.placeholder = "描述你希望如何修改这个元素…";
      textarea.setAttribute("aria-label", "节点标注内容");
      textarea.maxLength = 4000;
      textarea.style.cssText =
        "display:block;box-sizing:border-box;width:100%;resize:vertical;min-height:68px;max-height:180px;padding:8px 10px;background:var(--picker-soft);color:inherit;border:1px solid var(--picker-input-border);border-radius:7px;font:inherit;outline:none;";
      textarea.onfocus = () => {
        textarea.style.borderColor = "var(--picker-accent)";
      };
      textarea.onblur = () => {
        textarea.style.borderColor = "var(--picker-input-border)";
      };
      const actions = document.createElement("div");
      actions.className = "actions";
      actions.style.cssText =
        "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin-top:8px;";
      const button = (text, handler, primary = false) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        const background = primary ? "var(--picker-accent)" : "var(--picker-soft)";
        Object.assign(b.style, {
          appearance: "none",
          height: "32px",
          padding: "5px 10px",
          font: "12px/20px -apple-system, BlinkMacSystemFont, sans-serif",
          whiteSpace: "nowrap",
          cursor: "pointer",
          borderRadius: "7px",
          border: `1px solid ${primary ? "transparent" : "var(--picker-border)"}`,
          color: primary ? "var(--picker-on-accent)" : "var(--picker-text)",
          background,
          outline: "none",
          outlineOffset: "2px",
        });
        b.onfocus = () => {
          b.style.outline = "2px solid var(--picker-accent)";
        };
        b.onblur = () => {
          b.style.outline = "none";
        };
        b.onpointerenter = () => {
          if (primary) b.style.filter = "brightness(0.9)";
          else b.style.background = "var(--picker-hover)";
        };
        b.onpointerleave = () => {
          b.style.filter = "";
          b.style.background = background;
        };
        b.onclick = handler;
        actions.append(b);
      };
      button("取消", cancel);
      button("重新选择", () => {
        card.remove();
        card = null;
        selected = selection = null;
        input = null;
        label.hidden = false;
      });
      button("添加到会话", submit, true);
      textarea.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
      });
      card.append(heading, textarea, actions);
      box.parentNode.append(card);
      position();
      textarea.focus();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (active && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      }
    },
    true,
  );
  addEventListener("scroll", position, true);
  addEventListener("resize", position);
  const reportRoute = () => report("lumo-route", { url: location.href });
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      reportRoute();
      return result;
    };
  }
  addEventListener("popstate", reportRoute);
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      report("lumo-route", { url: location.href, title: document.title, loading: false });
    },
    { once: true },
  );
})();
