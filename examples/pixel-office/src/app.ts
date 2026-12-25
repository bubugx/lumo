// Pixel Office • no external resources or network requests.
import { canAnimate, isReducedMotion, subscribeMotion } from "@lumo/ui/motion";
import { office, type Snapshot } from "./model.ts";
(() => {
  "use strict";
  const root = document.getElementById("po"),
    $ = (id: string) => document.getElementById(id);
  const button = (id: string) => root.querySelector<HTMLButtonElement>("#" + id);
  const progress = root.querySelector("progress");
  const ctx = root.querySelector("canvas").getContext("2d");
  const ink = "#623f49",
    mint = "#84f4cd",
    peach = "#ffbc88",
    gold = "#ffda83";
  const rect = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(Math.floor(x), Math.floor(y), w, h);
  };
  function box(x, y, w, h, c) {
    rect(x - 1, y - 1, w + 2, h + 2, ink);
    rect(x, y, w, h, c);
  }
  function disc(x, y, r, c) {
    for (let j = -r; j <= r; j++) {
      const d = Math.round(Math.sqrt(r * r - j * j));
      rect(x - d, y + j, 2 * d + 1, 1, c);
    }
  }
  function plant(x, y, n = 1) {
    rect(x - 9, y - 2, 19, 4, "#31274077");
    for (let j = -1; j <= 1; j++) {
      for (let a = 0; a < 10 * n; a++) rect(x + a * j * 0.7, y - 6 - a, 2, 2, "#29415a");
      const u = x + 7 * n * j,
        v = y - 10 * n - (j ? 1 : 7);
      disc(u, v, 4 * n, "#20515a");
      disc(u - 1, v - 2, 3 * n, "#3f957d");
      rect(u - 2, v - 4, 3, 2, "#98d681");
    }
    box(x - 6, y - 7, 12, 8, "#b45755");
    rect(x - 7, y - 8, 14, 3, "#f9986c");
    rect(x - 5, y - 5, 3, 5, "#e17e63");
  }
  const canvas = root.querySelector("canvas");
  let W,
    H,
    cols,
    rows,
    capacity,
    places = [],
    sunset = false,
    heart = 0,
    catX = 0,
    catY = 0;
  function layout() {
    const w = Math.max(1, root.clientWidth),
      h = Math.max(1, root.clientHeight);
    const scale = Math.max(
      0.25,
      Math.min(w / 254, h / 267, Math.max(w / 536, h / (w / h < 1.3 ? 374 : 334))),
    );
    W = canvas.width = Math.round(w / scale);
    H = canvas.height = Math.round(h / scale);
    cols = W >= 432 ? 3 : 2;
    rows = H >= 365 ? 3 : 2;
    capacity = cols * rows;
    places = Array.from({ length: capacity }, (_, i) => [
      Math.round((((i % cols) + 0.5) * W) / cols),
      Math.round(77 + ((Math.floor(i / cols) + 0.5) * (H - 95)) / rows),
    ]);
  }
  function shelf(x, y, w) {
    box(x, y, w, 25, "#b27457");
    rect(x - 2, y - 3, w + 4, 4, "#ffcc86");
    for (let i = 0; i < 2; i++) {
      rect(x + 2, y + 2 + i * 11, w - 4, 9, "#734659");
      for (let k = 0; k < Math.floor((w - 6) / 4); k++) {
        const h = 5 + ((k * 7 + i) % 5);
        rect(
          x + 3 + 4 * k,
          y + 11 + i * 11 - h,
          3,
          h,
          ["#fff1b9", "#83c2a1", "#b38999", "#f38b63", "#78b7c3"][(k * 3 + i) % 5],
        );
        rect(x + 3 + 4 * k, y + 11 + i * 11 - h + 2, 3, 1, "#ffffff77");
      }
    }
  }
  function rug(x, y, w, h, c) {
    rect(x - w / 2 - 2, y - h / 2 + 3, w + 4, h - 6, "#b978553d");
    rect(x - w / 2, y - h / 2, w, h, c);
    for (const a of [-1, 1]) {
      rect(x - w / 2 + 2, y + a * (h / 2 - 3), w - 4, 1, "#fff4cf");
      rect(x + a * (w / 2 - 4), y - h / 2 + 3, 1, h - 5, "#fff4cf");
      for (let j = 0; j < w - 2; j += 4) rect(x - w / 2 + j, y + a * (h / 2 + 1) - 1, 2, 2, c);
    }
  }
  function board(x, y) {
    rug(x, y + 12, 98, 38, "#92a9bb");
    for (const dx of [-25, 25]) {
      rect(x + dx - 2, y - 11, 4, 38, ink);
      rect(x + dx - 6, y + 25, 12, 3, ink);
    }
    box(x - 33, y - 18, 66, 32, "#b47851");
    rect(x - 31, y - 16, 62, 28, "#fff6d9");
    for (let j = 0; j < 3; j++) {
      const u = x - 27 + j * 19;
      rect(u, y - 13, 14, 2, "#70958a");
      for (let k = 0; k < [2, 1, 2][j]; k++) {
        const v = y - 9 + k * 10;
        rect(u + 1, v + 1, 14, 8, "#d8c1a6");
        rect(u, v, 14, 8, ["#ffbd74", "#90ceca", "#f89b96"][(j + k) % 3]);
        rect(u + 2, v + 2, 8, 1, ink);
        rect(u + 2, v + 5, 5, 1, ink);
      }
    }
    rect(x - 16, y + 12, 6, 2, "#b84f53");
    rect(x - 8, y + 12, 5, 2, "#227486");
    plant(x + 37, y + 24, 1.4);
  }
  function lounge(x, y) {
    rug(x, y + 9, 104, 44, "#92c5ad");
    box(x - 34, y - 13, 68, 20, "#377a77");
    rect(x - 32, y - 12, 64, 12, "#77b9a2");
    for (let i = -1; i <= 1; i++) {
      box(x - 9 + 20 * i, y - 1, 19, 8, "#70a592");
      rect(x - 9 + 20 * i, y, 19, 3, "#a2d3aa");
    }
    for (const s of [-1, 1]) {
      box(x + 32 * s - 4, y - 5, 8, 15, "#569d91");
      rect(x + 32 * s - 3, y - 5, 6, 4, "#95d5a3");
      box(x + 21 * s - 5, y - 10, 10, 10, s > 0 ? "#f5b566" : "#fff0ba");
    }
    for (const j of [-1, 1]) rect(x + j * 15, y + 19, 3, 10, ink);
    box(x - 20, y + 13, 40, 9, "#c37c51");
    rect(x - 20, y + 13, 40, 6, "#ffcf89");
    plant(x + 9, y + 15);
    box(x - 14, y + 12, 7, 4, "#fcf0d4");
    rect(x - 13, y + 12, 5, 1, "#944951");
    if (W > 310) plant(x + 47, y + 5, 1.5);
  }
  function room(t) {
    const sky = ctx.createLinearGradient(0, 0, 0, 76);
    sky.addColorStop(0, sunset ? "#675695" : "#64bee0");
    sky.addColorStop(0.58, sunset ? "#f69399" : "#aff0f2");
    sky.addColorStop(1, sunset ? "#ffe496" : "#fff5ce");
    rect(0, 0, W, 81, sky);
    const sun = Math.floor(W * 0.65);
    disc(sun, 36, 23, "#ffed993f");
    disc(sun, 36, 16, "#ffdd83");
    disc(sun, 36, 13, "#fffacf");
    for (let i = 0; i < W / 54; i++) {
      const x = ((i * 87 + Math.floor(t / 10)) % (W + 65)) - 45,
        y = 11 + ((i * 37) % 31);
      for (const [dx, dy, r] of [
        [6, 0, 4],
        [13, -4, 6],
        [21, -3, 7],
        [29, 0, 4],
      ])
        disc(x + dx, y + dy, r, sunset ? "#ffd4be" : "#fffff1");
      rect(x, y, 37, 4, sunset ? "#ffbfaf" : "#fffeef");
      rect(x - 6, y + 6, 24, 1, "#fffbed");
    }
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < W / 13; i++) {
        const x = i * 13,
          y = 42 + ((i * 17 + j * 23) % 20) + j * 9,
          c = sunset ? ["#b17b94", "#776388"][j] : ["#93c7cd", "#6699ac"][j];
        rect(x, y, 13, 80 - y, c);
        rect(x + 9, y, 4, 80 - y, "#44488b20");
        if (i % 4 === 1) {
          rect(x + 3, y - 9, 1, 10, c);
          rect(x + 2, y - 3, 6, 3, c);
        }
        for (let k = 0; k < 3; k++)
          for (let q = 0; q < 5; q++)
            if ((k + i + q) % 3)
              rect(x + k * 4 + 1, y + 3 + q * 5, 2, 2, (k + q) % 2 ? "#ffecac" : "#ffffff66");
      }
    for (let i = 0; i < W; i += 5) {
      const y = 68 + ((i * 7) % 9);
      disc(i, y, 7, "#559a84");
      disc(i, y - 2, 5, "#94c774");
      rect(i - 2, y - 6, 4, 2, "#cbe58b");
    }
    const trim = "#9d624d";
    for (let i = 0; i < 2; i++) {
      rect(0, 23 + i * 48, W, 3, trim);
      rect(0, 23 + i * 48, W, 1, "#ffd493");
    }
    const pane = Math.max(1, Math.round(W / 6));
    for (let x = pane; x < W; x += pane) {
      rect(x - 3, 0, 6, 75, trim);
      rect(x - 2, 0, 3, 75, "#f6bb79");
      for (let y = 27; y < 70; y++) rect(x + 4 + (70 - y) * 0.55, y, 6, 1, "#ffffff20");
    }
    rect(0, 74, W, 10, "#935949");
    rect(0, 74, W, 4, "#ffc980");
    for (let y = 83; y < H; y += 9) {
      rect(0, y, W, 9, "#cb8c64");
      rect(0, y + 1, W, 8, ((y - 83) / 9) % 2 ? "#edb880" : "#f3c58e");
      for (let x = -55 + ((y * 13) % 58); x < W; x += 58) {
        rect(x, y, 1, 9, "#d49a6b");
        rect(x + 1, y + 1, 56, 1, "#ffd9a0");
        rect(x + 8, y + 4, 12, 1, "#dfaa75");
        rect(x + 30, y + 6, 22, 1, "#ffcf94");
      }
    }
    for (let i = 0; i < 6; i++)
      for (let y = 83; y < Math.min(165, H); y++)
        rect(pane * i + 15 - (y - 83) * 0.5, y, pane * 0.65, 1, "#fff9b53d");
    for (let side = 0; side < 2; side++) {
      const x = side ? W - 40 : 0;
      rect(x, 0, 40, 78, "#f2bb84");
      for (let j = 0; j < 9; j++) rect(x, j * 9, 40, 1, "#db996e");
      shelf(x + 1, 55, 38);
      plant(x + 20, 51, 1.55);
      for (let i = 0; i < 7; i++) {
        const u = side ? W - 42 - i * 4 : 42 + i * 4;
        const l = 7 + ((i * 13) % 27);
        rect(u, 0, 1, l, "#45856f");
        for (let j = 0; j < l; j += 5) {
          rect(u - 2, j, 3, 3, "#407c66");
          rect(u + 1, j + 2, 3, 3, "#74ac65");
        }
      }
      if (W / cols > 180) plant(side ? W - 14 : 14, H - 46, 1.7);
    }
    const x = W >> 1;
    rect(x - 19, 0, 38, 72, "#c58662");
    rect(x - 17, 0, 34, 72, "#ffdb9c");
    for (let j = 0; j < 6; j++) rect(x - 17, 8 * j, 34, 1, "#f6bf80");
    disc(x, 31, 14, ink);
    disc(x, 31, 13, "#b97550");
    disc(x, 31, 11, "#fff2ca");
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      rect(x + Math.round(Math.sin(a) * 9), 31 - Math.round(Math.cos(a) * 9), 1, 1, ink);
    }
    for (const [angle, len] of [
      [now.getMinutes() / 30, 8],
      [(now.getHours() + now.getMinutes() / 60) / 6, 5],
    ])
      for (let j = 0; j < len; j++)
        rect(
          x + Math.round(Math.sin(angle * Math.PI) * j),
          31 - Math.round(Math.cos(angle * Math.PI) * j),
          2,
          2,
          ink,
        );
    shelf(x - 23, 58, 46);
    plant(x + 11, 54);
    box(x - 17, 45, 11, 9, "#fc8860");
    rect(x - 15, 47, 7, 5, "#fff4be");
    for (const u of [Math.round(W * 0.26), Math.round(W * 0.74)]) {
      rect(u, 0, 1, 25, ink);
      disc(u, 27, 7, "#408883");
      rect(u - 10, 27, 21, 3, "#276962");
      rect(u - 8, 30, 17, 2, gold);
      rect(u - 3, 32, 7, 2, "#fffecc");
      disc(u, 32, 16, "#fffaaa24");
    }
  }
  function cat(t) {
    const x = catX,
      y = catY + Math.round(Math.sin(t / 6));
    rect(x - 10, y + 6, 22, 2, "#91485255");
    disc(x + 4, y, 6, "#db7743");
    rect(x - 5, y, 11, 6, "#ffe0ab");
    for (let j = -1; j <= 1; j++) {
      rect(x - 4 + 5 * j, y - 10, 4, 7, ink);
      rect(x - 3 + 5 * j, y - 9, 2, 6, "#ffa465");
    }
    box(x - 10, y - 7, 14, 11, "#ffb258");
    rect(x - 7, y - 1, 8, 5, "#fff1bf");
    for (let j = 0; j < 2; j++) rect(x - 8 + j * 8, y - 3, 2, t % 35 < 3 ? 1 : 3, ink);
    rect(x - 4, y, 2, 1, "#bf634d");
    rect(x + 8, y + 1, 5, 3, "#d76e39");
    rect(x + 12, y - 1, 3, 4, "#ffab55");
    if (heart > Date.now()) {
      const v = y - 20;
      for (let i = 0; i < 4; i++) rect(x - 3 + i, v + i, 7 - 2 * i, 1, "#e6405e");
      rect(x - 3, v - 2, 3, 2, "#e6405e");
      rect(x + 1, v - 2, 3, 2, "#e6405e");
    }
  }
  function desk(x, y, i, person, t) {
    const c = person?.color || "#73748b",
      working = person?.status === "running",
      blink = (t + 9 * i) % 53 < 2;
    rect(x - 48, y + 25, 96, 6, "#34233888");
    for (const dx of [-42, 36]) box(x + dx, y + 9, 5, 18, "#58405a");
    box(x - 46, y - 2, 92, 14, "#a55f54");
    rect(x - 46, y - 2, 92, 10, "#ed9c6d");
    rect(x - 46, y + 8, 92, 2, "#ffce8d");
    box(x + 25, y + 13, 17, 14, "#714258");
    rect(x + 28, y + 16, 11, 2, "#db8b69");
    rect(x + 28, y + 21, 11, 2, "#db8b69");
    const m = x + 9;
    rect(m - 3, y - 8, 6, 12, ink);
    rect(m - 9, y + 3, 18, 2, ink);
    box(m - 17, y - 18, 35, 18, "#484761");
    rect(m - 15, y - 16, 31, 13, "#1c2b43");
    for (let k = 0; k < 4; k++) {
      rect(m - 13, y - 14 + 3 * k, 3, 1, "#ac93dd");
      rect(
        m - 8,
        y - 14 + 3 * k,
        5 + ((k * 9 + i + Math.floor(t / (working ? 4 : 1000))) % 16),
        1,
        person ? (k % 2 ? c : "#a5bcf5") : "#38405c",
      );
    }
    if (working) rect(m + 11, y - 7, 2, 2, t % 8 < 4 ? mint : ink);
    box(x - 4, y + 6, 22, 4, "#c3adab");
    for (let k = 0; k < 5; k++) rect(x - 3 + 4 * k, y + 7, 3, 2, "#716482");
    box(x + 30, y, 6, 6, "#ffe6c1");
    rect(x + 31, y, 4, 1, "#6a4651");
    rect(x + 36, y + 1, 2, 3, "#fbe1b3");
    plant(x - 37, y + 3);
    if (!person) return;
    const hair = ["#55374f", "#37305b", "#975241", "#423557"][i],
      shirt = ["#33a6a6", "#a181ee", "#da6c54", "#578dde"][i];
    const u = x - 13,
      v = y - 4 + (working ? Math.floor(t / 3) % 2 : Math.floor((t + i) / 12) % 2);
    box(u - 7, y + 8, 15, 14, shirt);
    rect(u + 7, y + 10, 10, 4, shirt);
    rect(u + 15, y + 9 + (working ? t % 3 : 1), 5, 4, "#ffcf98");
    box(u - 8, v - 6, 17, 16, "#ffcc98");
    rect(u + 9, v, 2, 6, "#ffa979");
    rect(u + 4, v + 2, 2, blink ? 1 : 4, ink);
    rect(u + 1, v + 6, 3, 1, "#e78271");
    rect(u - 10, v - 8, 17, 4, ink);
    rect(u - 11, v - 5, 20, 6, hair);
    rect(u - 10, v - 7, 16, 5, hair);
    rect(u - 10, v - 3, 10, 12, hair);
    rect(u - 9, v - 6, 8, 2, "#ffffff32");
    if (i === 1) disc(u - 10, v - 7, 5, hair);
    if (i === 2) {
      rect(u - 10, v - 8, 17, 6, "#e98b4d");
      rect(u - 11, v - 4, 23, 3, "#ffc073");
    }
    if (i === 3) {
      rect(u + 2, v, 7, 1, ink);
      rect(u + 8, v + 1, 1, 5, ink);
      rect(u + 2, v + 6, 7, 1, ink);
    }
    rect(u - 6, v - 9, 3, 12, shirt);
    box(u - 8, v, 6, 7, shirt);
    rect(u - 6, v + 2, 2, 3, c);
    rect(u - 1, y + 22, 3, 8, ink);
    rect(u - 9, y + 28, 19, 3, ink);
    box(u - 10, y + 13, 19, 12, "#343654");
    rect(u - 8, y + 14, 15, 3, shirt);
    if (person.status === "failed") {
      box(x + 33, y - 19, 8, 11, "#d45568");
      rect(x + 36, y - 17, 2, 5, "white");
      rect(x + 36, y - 11, 2, 2, "white");
    }
  }

  const palette = {
    running: ["执行中", mint],
    pending: ["待开始", gold],
    waiting: ["等待中", gold],
    completed: ["已完成", "#96bcff"],
    failed: ["失败", "#ff8588"],
    cancelled: ["已取消", "#abb0ca"],
    canceled: ["已取消", "#abb0ca"],
    blocked: ["受阻", "#ff9780"],
    idle: ["空闲", "#c2bfd4"],
    paused: ["暂停", gold],
    skipped: ["已跳过", "#c2bfd4"],
  };
  const demo = {
    session: { name: "示例项目 · 开发个人主页" },
    roles: ["林夏 · 策划", "小麦 · 设计", "阿澈 · 开发", "星野 · 测试"].map((name, id) => ({
      id,
      name,
    })),
    run: {
      coordinatorId: 0,
      tasks: ["拆解页面需求", "绘制首页界面", "开发作品列表", "检查移动端布局"].map(
        (title, roleId) => ({
          title,
          roleId,
          status: ["completed", "running", "running", "pending"][roleId],
          stage: ["规划", "视觉设计", "前端实现", "验收"][roleId],
          waitingReason: roleId === 3 ? "等待作品列表开发完成" : "",
        }),
      ),
    },
  };
  const host = window.lumo;
  let surfaceVisible = document.documentElement.dataset.surface !== "hidden";
  let visible = surfaceVisible && !document.hidden;
  function syncVisibility() {
    const next = surfaceVisible && !document.hidden;
    if (visible === next) return;
    visible = next;
    if (!visible) {
      generation++;
      queued = false;
      return;
    }
    layout();
    render();
    refresh();
  }
  let preview = !host,
    data: Snapshot | null = null,
    loading = false,
    queued = false,
    error = "",
    people = [],
    generation = 0,
    page = 0,
    selected = 0,
    sessionId = null;
  let paused = false,
    animate = canAnimate(),
    frame = 0;
  function syncMotion() {
    const reduced = isReducedMotion();
    animate = canAnimate();
    button("pause").disabled = reduced;
    $("pause").textContent = reduced ? "动画已暂停" : paused ? "继续动画" : "暂停动画";
  }
  function statusInfo(s) {
    return palette[s] || [s || "未知", "#b3b3c9"];
  }
  let open = false,
    taskIndex = 0,
    hover = -1;
  const states = {
    running: ["▶", "#178667"],
    completed: ["✓", "#3381aa"],
    failed: ["!", "#ce4453"],
    blocked: ["!", "#bc513f"],
    waiting: ["Ⅱ", "#b77a27"],
    pending: ["…", "#b47a23"],
  };
  function badge(el, status) {
    const [sym, c] = states[status] || ["·", "#82788c"];
    el.textContent = sym;
    el.style.setProperty("--c", c);
  }
  function flip(n) {
    page = n;
    open = false;
    hover = -1;
    render();
  }
  function render() {
    if (!visible) return;
    const source: Snapshot = preview ? demo : data;
    if (source?.session?.id !== sessionId) {
      page = 0;
      open = false;
      sessionId = source?.session?.id;
    }
    const { tasks, members } = office(source);
    const last = people[selected]?.role.id;
    const lastTask = people[selected]?.own[taskIndex]?.id;
    people = members.map((member) => ({ ...member, color: statusInfo(member.status)[1] }));
    if (open) {
      selected = people.findIndex((p) => p.role.id === last);
      if (selected < 0) open = false;
      else {
        page = Math.floor(selected / capacity);
        const p = people[selected];
        const index = lastTask == null ? -1 : p.own.findIndex((t) => t.id === lastTask);
        if (lastTask != null) taskIndex = index >= 0 ? index : Math.max(0, p.own.indexOf(p.task));
      }
    }
    const pages = Math.max(1, Math.ceil(people.length / capacity));
    page = Math.max(0, Math.min(page, pages - 1));
    $("mode").textContent = preview
      ? "演示模式"
      : error
        ? "连接异常"
        : source
          ? "实时会话"
          : "等待会话";
    $("mode").classList.toggle("live", !preview && !!source);
    $("toggle").hidden = !host;
    $("toggle").textContent = preview ? "返回会话" : "查看演示";
    syncMotion();
    $("refresh").hidden = preview;
    $("theme").textContent = sunset ? "白天" : "日落";
    $("project").textContent = source?.session?.name || "暂无角色会话";
    $("stats").textContent =
      people.length +
      " 人 · " +
      people.filter((p) => p.status === "running").length +
      " 执行中 · " +
      tasks.filter((t) => t.status === "completed").length +
      "/" +
      tasks.length +
      " 完成";
    $("note").textContent = preview
      ? ""
      : error ||
        (!source
          ? "打开角色模式会话，或点击「查看演示」。"
          : !people.length
            ? "正在等待角色加入…"
            : "");
    $("note").hidden = !$("note").textContent;
    $("pages").hidden = pages === 1;
    button("prev").disabled = page === 0;
    button("next").disabled = page === pages - 1;
    $("page").textContent = page + 1 + " / " + pages;
    const focus = (document.activeElement as HTMLElement)?.dataset.seat;
    $("seats").replaceChildren();
    people.slice(page * capacity, (page + 1) * capacity).forEach((p, i) => {
      const n = page * capacity + i,
        b = document.createElement("button"),
        tag = document.createElement("span"),
        dot = document.createElement("i"),
        name = document.createElement("b"),
        state = document.createElement("small");
      b.type = "button";
      b.dataset.seat = String(n);
      const [x, y] = places[i];
      b.style.left = (x / W) * 100 + "%";
      b.style.width = 94 / cols + "%";
      const top =
        ((y - 22) / H) * root.clientHeight -
        (root.clientWidth > 680 && root.clientHeight > 510 ? 35 : 28);
      b.style.top = top + "px";
      b.style.height = ((y + 31) / H) * root.clientHeight - top + "px";
      tag.className = "tag";
      badge(dot, p.status);
      name.textContent = p.role.name || "未命名";
      state.textContent = statusInfo(p.status)[0];
      tag.append(dot, name, state);
      b.append(tag);
      if (p.task?.title) {
        const hint = document.createElement("span");
        hint.className = "tip";
        hint.textContent = p.task.title;
        b.append(hint);
      }
      b.setAttribute("aria-label", name.textContent + " · " + state.textContent);
      b.setAttribute("aria-pressed", String(open && n === selected));
      b.onpointerenter = () => {
        hover = i;
        draw();
      };
      b.onpointerleave = () => {
        hover = -1;
        draw();
      };
      b.onclick = () => {
        if (b.matches(":hover")) b.blur();
        open = !(selected === n && open);
        selected = n;
        taskIndex = Math.max(0, p.own.indexOf(p.task));
        details();
      };
      $("seats").append(b);
      if (focus === String(n)) b.focus({ preventScroll: true });
    });
    catX = cols === 3 ? Math.floor(W / 3) : Math.floor(W / 2);
    catY = Math.round((places[0][1] + places[cols][1]) / 2);
    $("cat").style.left = (catX / W) * 100 + "%";
    $("cat").style.top = (catY / H) * 100 + "%";
    details();
  }
  function details() {
    const card = $("card");
    card.hidden = !open;
    for (const b of $("seats").querySelectorAll("button"))
      b.setAttribute("aria-pressed", String(open && Number(b.dataset.seat) === selected));
    draw();
    if (!open) return;
    const p = people[selected];
    taskIndex = Math.min(taskIndex, Math.max(0, p.own.length - 1));
    const t = p.own[taskIndex],
      status = t?.status || "idle";
    badge($("dot"), status);
    $("who").textContent = p.role.name;
    const stages = {
      execution: "执行",
      planning: "规划",
      review: "复核",
      delivery: "交付",
      integration: "整合",
    };
    $("state").textContent = [statusInfo(status)[0], stages[t?.stage] || t?.stage]
      .filter(Boolean)
      .join(" · ");
    $("task").textContent = t?.title || "暂无分配任务";
    const done = p.own.filter((o) => o.status === "completed").length;
    $("detail").textContent = [t?.waitingReason, "完成 " + done + " / " + p.own.length]
      .filter(Boolean)
      .join(" · ");
    progress.max = p.own.length || 1;
    progress.value = done;
    progress.hidden = !p.own.length;
    $("history").hidden = p.own.length < 2;
    button("back").disabled = taskIndex === 0;
    button("forward").disabled = taskIndex >= p.own.length - 1;
    $("count").textContent = taskIndex + 1 + " / " + p.own.length;
    for (const id of ["state", "task", "detail"]) $(id).title = $(id).textContent;
    const [x, y] = places[selected % capacity],
      w = root.clientWidth,
      h = root.clientHeight;
    const cx = (x / W) * w,
      cy = (y / H) * h,
      cw = card.offsetWidth,
      ch = card.offsetHeight;
    const side = (w / cols) * 0.35;
    const left = cx + side + cw < w ? cx + side : cx - side - cw > 0 ? cx - side - cw : cx - cw / 2;
    const top = left === cx - cw / 2 ? (cy > h / 2 ? cy - ch - 45 : cy + 45) : cy - ch / 2;
    card.style.left = Math.max(6, Math.min(w - cw - 6, left)) + "px";
    card.style.top = Math.max(5, Math.min(h - ch - 6, top)) + "px";
  }
  function draw() {
    if (!visible) return;
    room(frame);
    places.forEach(([x, y], i) => {
      const p = people[page * capacity + i];
      if (!p && i === capacity - 2) {
        board(x, y);
        return;
      }
      if (!p && i === capacity - 1) {
        lounge(x, y);
        return;
      }
      const active = hover === i || (open && selected % capacity === i);
      rug(x, y + 10, 104, 46, active ? "#ec9467" : ["#86b7aa", "#96acca", "#d99c87"][i % 3]);
      if (!p) {
        desk(x, y, i % 4, null, frame);
        return;
      }
      const rest = ["idle", "completed", "waiting", "pending"].includes(p.status);
      desk(x, y, i % 4, rest ? null : p, frame);
      if (rest) {
        const sign = i % cols === cols - 1 ? -1 : 1;
        const distance = Math.min(60, Math.floor((W / cols) * 0.39)),
          step = (frame + 31 * i) % 140;
        const phase = step < 30 ? step / 30 : step < 90 ? 1 : step < 120 ? (120 - step) / 30 : 0;
        const walk = phase > 0 && phase < 1;
        const u = x + Math.round(sign * distance * phase) - Math.round(13 * (1 - phase)),
          v = y + Math.round(14 * Math.sin(phase * Math.PI));
        if (phase === 0) desk(x, y, i % 4, p, frame);
        else walker(u, v, i % 4, frame, walk, p);
      }
    });
    cat(frame);
    if (sunset) rect(0, 0, W, H, "#ff775422");
  }
  function walker(u, y, i, t, walking, p) {
    const shirt = ["#279486", "#9275dc", "#de7654", "#5284be"][i],
      hair = ["#663b42", "#45376c", "#994b39", "#433b51"][i],
      v = y + (walking ? Math.floor(t / 2) % 2 : Math.floor(t / 12) % 2);
    rect(u - 10, y + 23, 21, 3, "#804c473b");
    for (const j of [-1, 1]) {
      const dy = walking ? j * (Math.floor(t / 3) % 2 ? 2 : -2) : 0;
      rect(u + j * 4 - 2, v + 15, 5, 7 + dy, ink);
      rect(u + j * 4 - 3, v + 21 + dy, 7, 3, "#704452");
    }
    box(u - 7, v + 4, 14, 12, shirt);
    rect(u - 5, v + 5, 9, 2, "#ffffff77");
    box(u - 9, v - 10, 18, 14, "#ffce9c");
    rect(u - 10, v - 12, 20, 7, hair);
    rect(u - 7, v - 14, 14, 3, hair);
    rect(u - 10, v - 6, 3, 7, hair);
    rect(u + 7, v - 6, 3, 7, hair);
    for (const j of [-1, 1]) {
      rect(u + j * 4 - 1, v - 4, 2, 3, ink);
      rect(u + j * 5 - 1, v, 3, 1, "#f78972");
      rect(u + j * 9 - 1, v + 7, 3, 6, shirt);
      rect(u + j * 9 - 1, v + 12, 3, 3, peach);
    }
    rect(u - 1, v + 1, 3, 1, ink);
    rect(u - 11, v - 6, 3, 6, shirt);
    rect(u + 8, v - 6, 3, 6, shirt);
    if (!walking) {
      box(u + 3, v + 8, 7, 6, "#ffefd0");
      rect(u + 4, v + 8, 5, 1, ink);
      rect(u + 6, v + 4 - (t % 3), 1, 3, "#fff6db");
    }
  }
  async function refresh() {
    if (!host || preview || !visible) return;
    if (loading) {
      queued = true;
      return;
    }
    const request = generation;
    loading = true;
    try {
      const snapshot = await host.invoke<Snapshot>("collaboration.snapshot", {});
      if (request !== generation) return;
      data = snapshot;
      error = "";
    } catch {
      if (request !== generation) return;
      data = null;
      error = "无法读取角色会话，请检查会话读取权限并刷新。";
    } finally {
      loading = false;
      if (request === generation) render();
      if (queued) {
        queued = false;
        refresh();
      }
    }
  }
  $("toggle").onclick = () => {
    generation++;
    preview = !preview;
    open = false;
    page = selected = 0;
    if (!preview) data = null;
    render();
    refresh();
  };
  button("prev").onclick = () => flip(page - 1);
  button("next").onclick = () => flip(page + 1);
  $("close").onclick = () => {
    open = false;
    hover = -1;
    details();
  };
  button("back").onclick = () => {
    taskIndex--;
    details();
  };
  button("forward").onclick = () => {
    taskIndex++;
    details();
  };
  $("theme").onclick = () => {
    sunset = !sunset;
    render();
  };
  $("cat").onclick = () => {
    heart = Date.now() + 1400;
    draw();
    setTimeout(draw, 1500);
  };
  root.addEventListener("click", (e) => {
    if (open && e.target instanceof Element && !e.target.closest("article,button"))
      $("close").click();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) $("close").click();
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowRight") $(open ? "forward" : "next").click();
    if (e.key === "ArrowLeft") $(open ? "back" : "prev").click();
  });
  new ResizeObserver(() => {
    if (!visible) return;
    layout();
    render();
  }).observe(root);
  layout();
  $("refresh").onclick = refresh;
  $("pause").onclick = () => {
    paused = !paused;
    syncMotion();
  };
  subscribeMotion(syncMotion);
  document.addEventListener("visibilitychange", syncVisibility);
  if (host) {
    host.on("context.changed", (detail) => {
      if (detail?.scopeChanged) {
        generation++;
        data = null;
        error = "";
        if (!preview) render();
      }
      refresh();
    });
    host.on("collaboration.changed", refresh);
    host.on("surface.changed", (detail) => {
      if (typeof detail?.visible !== "boolean") return;
      surfaceVisible = detail.visible;
      syncVisibility();
    });
  }
  render();
  refresh();
  setInterval(() => {
    if (!paused && animate && visible) {
      frame++;
      draw();
    }
  }, 100);
})();
