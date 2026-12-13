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
      label.style.display = "none";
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
  const setActive = (value) => {
    active = value;
    if (!active) {
      host?.remove();
      host = box = label = card = input = null;
      target = selected = selection = null;
      return;
    }
    if (!document.documentElement || host) return;
    host = document.createElement("div");
    host.setAttribute("data-lumo-picker", "");
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `:host{color-scheme:light dark}*{box-sizing:border-box}.annotation{position:fixed;width:min(350px,calc(100vw - 16px));background:light-dark(#fff,#25262b);color:light-dark(#272727,#eee);border:1px solid light-dark(#dedee4,#53545d);border-radius:12px;padding:12px;box-shadow:0 5px 24px #0003;pointer-events:auto;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}.heading{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:8px}textarea{width:100%;resize:vertical;min-height:68px;max-height:180px;padding:8px;background:light-dark(#f6f6f8,#303139);color:inherit;border:1px solid transparent;border-radius:7px;font:inherit;outline:none}textarea:focus-visible{border-color:#799ce6}.actions{display:flex;justify-content:flex-end;gap:6px;margin-top:8px}button{border:0;border-radius:6px;padding:6px 9px;font:inherit;cursor:pointer;background:light-dark(#eeeef2,#41424b);color:inherit}button:focus-visible{outline:2px solid #799ce6;outline-offset:2px}.add{background:#6260b3;color:white}`;
    box = document.createElement("div");
    box.style.cssText =
      "position:fixed;border:2px solid #6b8ee4;background:#799ce61a;border-radius:3px;pointer-events:none;";
    label = document.createElement("div");
    label.style.cssText =
      "position:fixed;background:#4c6fae;color:white;padding:4px 7px;border-radius:4px;font:11px/1.4 -apple-system,sans-serif;max-width:340px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;";
    shadow.append(style, box, label);
    document.documentElement.append(host);
  };
  window.__lumoPicker = { setActive };
  document.addEventListener(
    "pointermove",
    (e) => {
      if (!active || selected || !(e.target instanceof Element) || e.composedPath().includes(host))
        return;
      target = e.target;
      position();
    },
    true,
  );
  document.addEventListener(
    "click",
    (e) => {
      if (!active || !(e.target instanceof Element) || e.composedPath().includes(host)) return;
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
      card = document.createElement("div");
      card.className = "annotation";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-label", "节点标注");
      const heading = document.createElement("div");
      heading.className = "heading";
      heading.textContent = selection.selector;
      input = document.createElement("textarea");
      input.placeholder = "描述你希望如何修改这个元素…";
      input.setAttribute("aria-label", "节点标注内容");
      input.maxLength = 4000;
      const actions = document.createElement("div");
      actions.className = "actions";
      const button = (text, handler, className = "") => {
        const b = document.createElement("button");
        b.textContent = text;
        b.className = className;
        b.onclick = handler;
        actions.append(b);
      };
      button("取消", cancel);
      button("重新选择", () => {
        card.remove();
        card = null;
        selected = selection = null;
        input = null;
        label.style.display = "";
      });
      button("添加到会话", submit, "add");
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
      });
      card.append(heading, input, actions);
      box.parentNode.append(card);
      position();
      input.focus();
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
