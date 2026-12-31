// Runs inside the isolated workspace webview. No native bridge is exposed to pages.
(() => {
  if (window.__lumoBrowserTools) return;
  const errors = [];
  const truncate = (value: string, limit: number) => {
    if (value.length <= limit) return value;
    const last = value.charCodeAt(limit - 1);
    const next = value.charCodeAt(limit);
    const splitsPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
    return value.slice(0, splitsPair ? limit - 1 : limit);
  };
  const recordError = (value) => {
    errors.push(truncate(String(value), 1000));
    if (errors.length > 40) errors.shift();
  };
  addEventListener("error", (event) => recordError(event.message));
  addEventListener("unhandledrejection", (event) =>
    recordError(event.reason?.message || event.reason),
  );
  const nodes = new Map();
  let sequence = 0;
  const controls =
    'a,button,input,textarea,select,iframe,[contenteditable]:not([contenteditable="false"]),[tabindex],[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[role="option"],[role="slider"],[role="spinbutton"],[role="treeitem"],[role="listbox"]';
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    return (
      !!rect.width &&
      !!rect.height &&
      style.visibility !== "hidden" &&
      style.visibility !== "collapse" &&
      style.display !== "none"
    );
  };
  const disabled = (node) =>
    !!node.disabled ||
    node.matches(':disabled,[aria-disabled="true"]') ||
    !!node.closest("[inert]");
  const readonly = (node) => !!node.readOnly || node.getAttribute("aria-readonly") === "true";
  const sensitive = (node) => node.tagName === "INPUT" && ["password", "file"].includes(node.type);
  const text = (node) => String(node.innerText || node.textContent || "").trim();
  const labelText = (node) => {
    const clone = node.cloneNode(true);
    clone
      .querySelectorAll("input,textarea,select,button,script,style")
      .forEach((control) => control.remove());
    return text(clone);
  };
  const name = (node) => {
    const root = node.getRootNode();
    const labelled = (node.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => root.getElementById?.(id) || node.ownerDocument.getElementById(id))
      .filter(Boolean)
      .map(text)
      .join(" ");
    return truncate(
      node.getAttribute("aria-label") ||
        labelled ||
        [...(node.labels || [])].map(labelText).join(" ") ||
        node.placeholder ||
        node.title ||
        (["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName)
          ? node.tagName === "INPUT" && ["button", "submit", "reset"].includes(node.type)
            ? node.value
            : ""
          : text(node)),
      160,
    );
  };
  const rootText = (root) =>
    root.nodeType === 9
      ? root.body?.innerText || ""
      : [...root.children]
          .filter(
            (node) => !["SCRIPT", "STYLE", "TEMPLATE"].includes(node.tagName) && visible(node),
          )
          .map(text)
          .join("\n");
  function frameDocument(frame: HTMLIFrameElement) {
    // WebKit logs a page error for cross-origin contentDocument, even when it returns null.
    try {
      return frame.contentWindow?.document;
    } catch {
      return undefined;
    }
  }
  // Shadow roots and same-origin frames share the latest snapshot's node map.
  function scan(onElement?, onText?, onFrame?) {
    let visited = 0;
    const walk = (root, parents = [], depth = 0) => {
      if (depth > 12 || visited > 6000) return;
      onText?.(rootText(root));
      for (const node of root.querySelectorAll("*")) {
        if (++visited > 6000) break;
        if (!visible(node)) continue;
        onElement?.(node, parents);
        if (node.shadowRoot) walk(node.shadowRoot, parents, depth + 1);
        if (node.tagName !== "IFRAME") continue;
        const document = frameDocument(node);
        onFrame?.({
          title: node.title || "",
          url: node.src || "",
          accessible: !!document,
          reason: document ? undefined : "跨域或未就绪的 iframe，无法读取或操作内部节点",
        });
        if (document) walk(document, [...parents, { frame: node, document }], depth + 1);
      }
    };
    walk(document);
  }
  function target(id) {
    const record = nodes.get(String(id));
    if (
      !record ||
      !record.node.isConnected ||
      record.parents.some(
        ({ frame, document }) => !frame.isConnected || frameDocument(frame) !== document,
      )
    )
      throw Error("节点已变化，请重新读取页面");
    if (disabled(record.node)) throw Error("节点不可用");
    if (!visible(record.node)) throw Error("节点当前不可见，请重新读取页面");
    record.parents.forEach(({ frame }) =>
      frame.scrollIntoView({ block: "center", inline: "nearest" }),
    );
    record.node.scrollIntoView({ block: "center", inline: "nearest" });
    return record.node;
  }
  const inputEvents = (node) => {
    const view = node.ownerDocument.defaultView;
    node.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    node.dispatchEvent(new view.Event("change", { bubbles: true, composed: true }));
  };
  function activate(node) {
    if (
      (node.tagName === "INPUT" && node.type === "file") ||
      (node.tagName === "A" && node.hasAttribute("download"))
    )
      throw Error("此工具暂不支持文件上传或下载");
    if (typeof node.click !== "function") throw Error("该节点不支持点击");
    const blank = node.tagName === "A" && node.target === "_blank";
    if (blank) node.target = "_self";
    try {
      node.click();
    } finally {
      if (blank) node.target = "_blank";
    }
  }
  function select(node, values) {
    if (node.tagName !== "SELECT") throw Error("该节点不是原生下拉框，请按快照中的实际控件操作");
    if (
      !Array.isArray(values) ||
      !values.length ||
      values.length > 100 ||
      values.some((value) => typeof value !== "string" || value.length > 2000)
    )
      throw Error("请选择有效的选项值");
    if (!node.multiple && values.length !== 1) throw Error("单选下拉框只能选择一个值");
    const options = [...node.options];
    for (const value of values)
      if (
        !options.some(
          (option) =>
            option.value === value && !option.disabled && !option.closest("optgroup[disabled]"),
        )
      )
        throw Error("选项不存在或不可用，请重新读取页面");
    const selected = new Set(values);
    for (const option of options)
      option.selected =
        selected.has(option.value) && !option.disabled && !option.closest("optgroup[disabled]");
    inputEvents(node);
    return {
      selected: true,
      values: [...node.selectedOptions].map((option) => option.value),
      synthetic: true,
    };
  }
  const keys = new Set([
    "Enter",
    "Escape",
    "Tab",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "Backspace",
    "Delete",
  ]);
  const keyCodes = {
    Enter: 13,
    Escape: 27,
    Tab: 9,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
    Home: 36,
    End: 35,
    Backspace: 8,
    Delete: 46,
  };
  function activeElement(root: Document | ShadowRoot = document): HTMLElement {
    const node = (root.activeElement ||
      (root instanceof Document ? root.body : null)) as HTMLElement;
    if (node?.shadowRoot?.activeElement) return activeElement(node.shadowRoot);
    if (node?.tagName === "IFRAME") {
      const child = frameDocument(node as HTMLIFrameElement);
      if (child) return activeElement(child);
    }
    return node;
  }
  window.__lumoBrowserTools = {
    run(action: string, args: BrowserActionArgs = {}) {
      if (action === "snapshot") {
        nodes.clear();
        const elements = [],
          frames = [],
          parts = [];
        let remaining = 18000;
        scan(
          (node, parents) => {
            if (elements.length >= 180) return;
            const style = node.ownerDocument.defaultView.getComputedStyle(node);
            const scrollable =
              /(auto|scroll)/.test(style.overflow + style.overflowX + style.overflowY) &&
              (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth);
            if (!node.matches(controls) && !scrollable) return;
            const id = String(++sequence);
            nodes.set(id, { node, parents });
            const element: Record<string, unknown> = {
              id,
              tag: node.tagName.toLowerCase(),
              role: node.getAttribute("role") || (scrollable ? "scroll-region" : undefined),
              name: name(node),
              href: node.tagName === "A" ? node.href : undefined,
              type: node.type,
              disabled: disabled(node),
              readonly: readonly(node),
            };
            if (!sensitive(node)) {
              if (["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName))
                element.value = truncate(String(node.value), 20000);
              else if (node.isContentEditable) element.value = truncate(text(node), 20000);
            }
            if (node.isContentEditable) element.contenteditable = true;
            if (node.tagName === "INPUT" && ["checkbox", "radio"].includes(node.type))
              element.checked = node.checked;
            else if (node.hasAttribute("aria-checked"))
              element.checked = node.getAttribute("aria-checked");
            if (node.hasAttribute("aria-expanded"))
              element.expanded = node.getAttribute("aria-expanded");
            if (node.hasAttribute("aria-selected"))
              element.selected = node.getAttribute("aria-selected");
            if (node.tagName === "SELECT") {
              element.multiple = node.multiple;
              element.options = [...node.options].slice(0, 100).map((option) => ({
                value: truncate(option.value, 2000),
                label: truncate(option.label, 160),
                selected: option.selected,
                disabled: option.disabled || !!option.closest("optgroup[disabled]"),
              }));
              if (node.options.length > 100) element.optionsTruncated = true;
            }
            if (scrollable)
              element.scroll = {
                x: node.scrollLeft,
                y: node.scrollTop,
                width: node.scrollWidth,
                height: node.scrollHeight,
              };
            elements.push(element);
          },
          (value) => {
            if (remaining > 0) {
              parts.push(truncate(value, remaining));
              remaining -= value.length;
            }
          },
          (frame) => {
            if (frames.length < 40) frames.push(frame);
          },
        );
        return {
          url: location.href,
          title: document.title,
          viewport: { width: innerWidth, height: innerHeight },
          scroll: { x: scrollX, y: scrollY, height: document.documentElement.scrollHeight },
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
          text: truncate(parts.join("\n"), 18000),
          elements,
          frames,
          errors: [...errors],
        };
      }
      if (action === "wait") {
        let matched = !args.text;
        if (args.text)
          scan(undefined, (value) => {
            if (value.includes(String(args.text))) matched = true;
          });
        return {
          ready:
            document.readyState !== "loading" &&
            matched &&
            (!args.url || location.href.includes(String(args.url))),
          url: location.href,
        };
      }
      if (action === "scroll") {
        const x = Math.max(-4000, Math.min(4000, Number(args.horizontalPixels) || 0));
        const y = Math.max(
          -4000,
          Math.min(4000, args.pixels === undefined ? 600 : Number(args.pixels) || 0),
        );
        const node = args.id === undefined ? window : target(args.id);
        node.scrollBy({ left: x, top: y, behavior: "instant" });
        return {
          x: node === window ? scrollX : node.scrollLeft,
          y: node === window ? scrollY : node.scrollTop,
        };
      }
      if (action === "press") {
        if (!keys.has(args.key)) throw Error("不支持的按键；文本内容请使用填写工具");
        const node = args.id === undefined ? activeElement() : target(args.id);
        if (!node || disabled(node)) throw Error("当前没有可用的焦点控件");
        node.focus();
        const view = node.ownerDocument.defaultView;
        const keyEvent = {
          key: args.key,
          code: args.key,
          keyCode: keyCodes[args.key],
          which: keyCodes[args.key],
          bubbles: true,
          cancelable: true,
          composed: true,
        };
        const accepted = node.dispatchEvent(new view.KeyboardEvent("keydown", keyEvent));
        let defaultAction = "none";
        if (accepted && args.key === "Tab") {
          const order = [];
          scan((element) => {
            if (
              element.matches(controls) &&
              element.tabIndex >= 0 &&
              !disabled(element) &&
              element.tagName !== "IFRAME"
            )
              order.push(element);
          });
          order.sort(
            (a, b) =>
              (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity),
          );
          const next = order[(order.indexOf(node) + 1) % order.length];
          if (next) {
            next.focus();
            defaultAction = "focus-next";
          }
        } else if (accepted && args.key === "Enter") {
          if (
            node.matches(
              'button,a[href],input[type="button"],input[type="submit"],input[type="reset"],input[type="checkbox"],input[type="radio"]',
            )
          ) {
            activate(node);
            defaultAction = "click";
          } else if (node.tagName === "INPUT" && !sensitive(node) && node.form && !readonly(node)) {
            const form = node.form;
            const submitter = [...form.elements].find(
              (element) =>
                !disabled(element) &&
                ((element.tagName === "BUTTON" && element.type === "submit") ||
                  (element.tagName === "INPUT" && ["submit", "image"].includes(element.type))),
            );
            form.requestSubmit(submitter);
            defaultAction = "submit";
          }
        }
        node.dispatchEvent(new view.KeyboardEvent("keyup", keyEvent));
        return {
          pressed: args.key,
          synthetic: true,
          trusted: false,
          defaultAction,
          limitation:
            "合成键盘事件；仅补充 Tab 焦点及 Enter 点击/表单提交，其余原生快捷键、光标或文字编辑默认行为不受支持",
        };
      }
      if (["click", "fill", "hover", "select"].includes(action)) {
        const node = target(args.id),
          view = node.ownerDocument.defaultView;
        if (action === "hover") {
          const rect = node.getBoundingClientRect(),
            position = {
              clientX: rect.x + rect.width / 2,
              clientY: rect.y + rect.height / 2,
              composed: true,
            };
          for (const type of [
            "pointerover",
            "pointerenter",
            "mouseover",
            "mouseenter",
            "mousemove",
          ]) {
            const Event = type.startsWith("pointer") ? view.PointerEvent : view.MouseEvent;
            node.dispatchEvent(new Event(type, { ...position, bubbles: !type.endsWith("enter") }));
          }
          return {
            hovered: true,
            synthetic: true,
            trusted: false,
            limitation: "合成悬停事件，不能触发系统鼠标移动或 CSS :hover；请读取页面确认实际结果",
          };
        }
        if (action === "click") {
          activate(node);
          return { clicked: true, synthetic: true, trusted: false };
        }
        if (readonly(node)) throw Error("控件只读，不能修改");
        if (action === "select") return select(node, args.values);
        const value = truncate(String(args.text ?? ""), 20000);
        if (
          sensitive(node) ||
          (!["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName) && !node.isContentEditable)
        )
          throw Error("该控件不支持文本填写");
        if (node.tagName === "SELECT") return { ...select(node, [value]), filled: true };
        if (
          node.tagName === "INPUT" &&
          ![
            "text",
            "search",
            "email",
            "url",
            "tel",
            "number",
            "date",
            "datetime-local",
            "month",
            "week",
            "time",
          ].includes(node.type)
        )
          throw Error("该控件不支持文本填写，请使用其对应操作");
        if (node.maxLength >= 0 && value.length > node.maxLength)
          throw Error("填写内容超过控件允许的长度");
        node.focus();
        if (
          !node.dispatchEvent(
            new view.InputEvent("beforeinput", {
              data: value,
              inputType: "insertReplacementText",
              bubbles: true,
              cancelable: true,
              composed: true,
            }),
          )
        )
          throw Error("页面取消了文本输入，内容未修改");
        if (node.isContentEditable) node.textContent = value;
        else {
          const prototype =
            node.tagName === "INPUT"
              ? view.HTMLInputElement.prototype
              : view.HTMLTextAreaElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, "value").set.call(node, value);
        }
        inputEvents(node);
        return {
          filled: true,
          synthetic: true,
          value: node.isContentEditable ? text(node) : node.value,
        };
      }
      throw Error("不支持的浏览器动作");
    },
  };
})();
