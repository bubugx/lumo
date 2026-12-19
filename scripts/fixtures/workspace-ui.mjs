// Runs inside the production workbench. Drive only the DOM, never the state store.
export async function exerciseWorkspace(endpoint) {
  const params = new URLSearchParams(location.search);
  if (params.has("pet") || params.has("voice")) return;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const post = async (path, value = {}) => {
    const result = await fetch(endpoint + path, { method: "POST", body: JSON.stringify(value) });
    if (!result.ok) throw Error(await result.text());
    return result.json();
  };
  const check = (ok, label) => {
    if (!ok) throw Error(label);
  };
  async function until(read, label, timeout = 12000) {
    const start = performance.now();
    while (performance.now() - start < timeout) {
      const value = read();
      if (value) return value;
      await wait(15);
    }
    throw Error("Timeout " + label);
  }
  const q = (selector) => document.querySelector(selector);
  const named = (selector, name) =>
    [...document.querySelectorAll(selector)].find((node) => node.textContent.trim() === name);
  const input = (el, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const errors = [],
    gaps = [],
    switches = [],
    scroll = [];
  addEventListener("error", (e) => {
    if (e.message) errors.push(e.message);
  });
  addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
  let previous = performance.now(),
    firstContentMs;
  const beat = setInterval(() => {
    const now = performance.now();
    gaps.push(now - previous);
    previous = now;
    if (firstContentMs === undefined && q(".conversation-scroll .message")) firstContentMs = now;
  }, 16);
  const output = { timeOrigin: performance.timeOrigin, errors, switches, scroll };
  try {
    const { round, count, cycles } = await post("/round");
    output.round = round;
    const start = await until(
      () => performance.getEntriesByName("lumo:content_ready")[0],
      "workbench",
      90000,
    );
    output.readyMs = start.duration;
    const name = "滚动验收 " + round;
    const button = async (title) =>
      (await until(() => named(".chat-name", title), "session " + title)).closest(".chat-open");
    const visible = (id) => {
      const el = document.getElementById("message-" + id);
      return el && el.getBoundingClientRect().height > 0 && el;
    };
    await button(name);
    await until(() => firstContentMs, "first message", 30000);
    output.firstContentMs = firstContentMs;
    output.pendingBeforeSearch = window.__pendingMessages();
    check(
      round === 0 || output.pendingBeforeSearch > 0,
      "no deferred message bodies after restart",
    );
    output.startupMaxGapMs = Math.max(...gaps);
    gaps.length = 0;
    const open = async (title, id) => {
      const el = await button(title);
      const before = performance.now();
      el.click();
      await until(() => el.getAttribute("aria-current") === "page" && visible(id), "switch " + id);
      await frame();
      switches.push(performance.now() - before);
    };
    const needle = "orchidwitness901";
    const last = count - 1;
    const searchStart = performance.now();
    q(".global-search-trigger").click();
    input(await until(() => q(".global-search-field input"), "search box"), needle);
    const title = "合成历史 " + last;
    const hit = await until(
      () =>
        document.querySelectorAll(".global-search-result").length === 1 &&
        named(".global-search-result:enabled .global-search-result-text strong", title),
      "non-active message search",
      30000,
    );
    output.searchMs = performance.now() - searchStart;
    hit.closest("button").click();
    await until(
      () =>
        !q(".global-search-modal") &&
        visible("qa-shape-message-" + last + "-11")?.textContent.includes(needle),
      "search result body",
    );
    output.searchOpenMs = performance.now() - searchStart;
    output.pendingAfterSearch = window.__pendingMessages();
    if (round > 0 && count > 2) {
      check(
        output.pendingAfterSearch >= output.pendingBeforeSearch - 6,
        "global search permanently expanded unrelated conversations",
      );
    }
    for (let cycle = 0; cycle < cycles; cycle++) {
      await open("合成历史 0", "qa-shape-message-0-11");
      await open(name, "scroll-239");
      const viewport = q(".conversation-scroll");
      check(viewport.scrollHeight > 3 * viewport.clientHeight, "history too short");
      let previousFrame = await frame(),
        moves = 0;
      const total = 44;
      for (let i = 0; i < total; i++) {
        const before = viewport.scrollTop;
        viewport.scrollTop = before + (i < total / 2 ? -1 : 1) * viewport.clientHeight * 0.85;
        const now = await frame();
        const rect = viewport.getBoundingClientRect();
        const rows = [...viewport.querySelectorAll(".messages>.message")];
        const present = rows.some((row) => {
          const r = row.getBoundingClientRect();
          return r.bottom > rect.top + 4 && r.top < rect.bottom - 4 && row.textContent.length > 40;
        });
        if (Math.abs(viewport.scrollTop - before) > 1) moves++;
        scroll.push({ gapMs: now - previousFrame, mounted: rows.length, present });
        previousFrame = now;
      }
      check(moves > 12, "scroll did not move");
      for (let i = 0; i < 90 && !visible("scroll-0"); i++) {
        viewport.scrollTop = 0;
        await wait(35);
      }
      check(visible("scroll-0"), "oldest message not mounted");
      viewport.scrollTop = viewport.scrollHeight;
      await until(
        () => visible("scroll-239") && !visible("scroll-0"),
        "return to latest / release old rows",
      );
    }
    const target = await button(name);
    const box = target.getBoundingClientRect();
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + 20,
        clientY: box.top + 8,
      }),
    );
    (await until(() => named(".session-menu-item", "重命名"), "rename menu")).click();
    const renamed = "滚动验收 " + (round + 1);
    const field = await until(
      () => q('.session-dialog-form input[aria-label="会话名称"]'),
      "rename input",
    );
    input(field, renamed);
    await frame();
    const change = performance.now();
    q(".session-dialog-form .primary").click();
    await button(renamed);
    output.renameMs = performance.now() - change;
    await post("/saved");
    output.renameToDiskMs = performance.now() - change;
    output.phases = performance
      .getEntriesByType("measure")
      .filter((e) => e.name.startsWith("lumo:"))
      .map((e) => ({ name: e.name, ms: e.duration }));
    output.maxGapMs = Math.max(...gaps);
    output.heartbeats = gaps.length;
    check(
      scroll.every((s) => s.present),
      "empty visible history during scrolling",
    );
    check(
      scroll.every((s) => s.mounted < 100),
      "too many mounted messages",
    );
    check(!errors.length, "unexpected renderer errors");
    output.passed = true;
  } catch (error) {
    output.passed = false;
    output.error = String(error);
    output.screen = document.body?.innerText.slice(0, 240);
  } finally {
    clearInterval(beat);
    await post("/done", output);
  }
}
