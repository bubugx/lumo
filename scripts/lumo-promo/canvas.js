/* Deterministic 1920×1080 motion design. All product images are actual Lumo assets. */
(() => {
  const { assets, scenes, captions } = window.PROMO;
  const canvas = document.querySelector("canvas");
  const c = canvas.getContext("2d", { alpha: false });
  const W = 1920,
    H = 1080;
  const C = {
    white: "#f5f5fc",
    muted: "#a6a9c1",
    purple: "#a99bff",
    mint: "#b5f3e5",
    dark: "#090b18",
    line: "#31374f",
  };
  const font = '"PingFang SC", "Hiragino Sans GB", sans-serif';
  const latin = '"Avenir Next", "Helvetica Neue", sans-serif';
  const mono = '"SFMono-Regular", Menlo, monospace';
  const duration = scenes.reduce((a, s) => a + s.duration, 0);
  let start = 0;
  scenes.forEach((s) => {
    s.start = start;
    start += s.duration;
  });
  const imgs = {};
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);
  const smooth = (x) => {
    x = clamp(x);
    return x * x * (3 - 2 * x);
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  const enter = (t, delay = 0, d = 0.8) => ease((t - delay) / d);
  const alpha = (a, fn) => {
    c.save();
    c.globalAlpha *= clamp(a);
    fn();
    c.restore();
  };

  function rr(x, y, w, h, r = 22, fill, stroke, lw = 1) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    if (fill) {
      c.fillStyle = fill;
      c.fill();
    }
    if (stroke) {
      c.lineWidth = lw;
      c.strokeStyle = stroke;
      c.stroke();
    }
  }
  function line(x1, y1, x2, y2, color = C.line, w = 1) {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.strokeStyle = color;
    c.lineWidth = w;
    c.stroke();
  }
  function txt(s, x, y, size = 28, color = C.white, weight = 400, face = font, align = "left") {
    c.fillStyle = color;
    c.font = `${weight} ${size}px ${face}`;
    c.textAlign = align;
    c.textBaseline = "alphabetic";
    c.fillText(s, x, y);
  }
  function dot(x, y, r = 4, color = C.mint) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  }
  function glow(x, y, r, color = "#7665d8", a = 0.24) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    alpha(a, () => {
      c.fillStyle = g;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    });
  }
  function pill(s, x, y, w = 220, color = C.purple, active = true) {
    rr(x, y, w, 52, 26, active ? "#1d203a" : "#111627", active ? color + "88" : "#34394d");
    dot(x + 25, y + 26, 4, color);
    txt(s, x + 44, y + 34, 21, C.white, 500);
  }
  function revealText(s, x, y, size, t, delay = 0, color = C.white, weight = 600) {
    const p = enter(t, delay, 0.8);
    alpha(p, () => txt(s, x, y + (1 - p) * 24, size, color, weight));
  }
  function title(lines, x, y, t, size = 66) {
    lines.forEach((s, i) => revealText(s, x, y + i * (size + 22), size, t, 0.18 + i * 0.12));
  }
  function kicker(s, x, y, t) {
    alpha(enter(t, 0.05), () => txt(s, x, y, 18, C.mint, 500, mono));
  }
  function body(lines, x, y, t, delay = 0.6, size = 27) {
    lines.forEach((s, i) =>
      alpha(enter(t, delay + i * 0.12), () => txt(s, x, y + i * 43, size, C.muted, 400)),
    );
  }
  function shadow(fn, blur = 48) {
    c.save();
    c.shadowBlur = blur;
    c.shadowColor = "#00000080";
    c.shadowOffsetY = 22;
    fn();
    c.restore();
  }
  function dashedRing(x, y, rx, ry, t, a = 0.4) {
    c.save();
    c.translate(x, y);
    c.rotate(-0.16);
    c.setLineDash([4, 16]);
    c.lineDashOffset = -t * 12;
    c.beginPath();
    c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    c.strokeStyle = `rgba(169,155,255,${a})`;
    c.lineWidth = 1.5;
    c.stroke();
    c.restore();
  }
  function orb(t, x = 1440, y = 510, r = 300) {
    glow(x, y, 580, "#6851b4", 0.3);
    dashedRing(x, y, r + 70, r * 0.58, t, 0.36);
    dashedRing(x, y, r + 10, r * 0.9, -t * 0.7, 0.24);
    c.save();
    c.translate(x, y);
    c.rotate(0.38);
    c.beginPath();
    c.ellipse(0, 0, r + 80, r * 0.65, 0, 0, Math.PI * 2);
    c.strokeStyle = "#6abdb53b";
    c.lineWidth = 1;
    c.stroke();
    c.restore();
    for (let i = 0; i < 4; i++) {
      const a = t * 0.12 + (i * Math.PI) / 2;
      dot(x + Math.cos(a) * (r + 70), y + Math.sin(a) * r * 0.58, 4, i % 2 ? C.purple : C.mint);
    }
  }
  function base(t, idx) {
    c.fillStyle = C.dark;
    c.fillRect(0, 0, W, H);
    const g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#080d19");
    g.addColorStop(0.56, "#10112a");
    g.addColorStop(1, "#211b36");
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    glow(1540, 380, 850, "#5c458c", 0.2);
    glow(350, 900, 740, "#174b57", 0.12);
    c.save();
    c.globalAlpha = 0.13;
    for (let i = -1; i < 32; i++)
      line(i * 72 - ((t * 2) % 72), 0, i * 72 - ((t * 2) % 72), H, "#8494b2", 0.5);
    for (let i = 0; i < 17; i++) line(0, i * 72, W, i * 72, "#8494b2", 0.5);
    c.restore();
    for (let i = 0; i < 56; i++) {
      const x = (i * 811.7 + 73 + t * 5 * (i % 2 ? 1 : -1) + W * 10) % W;
      const y = (i * 433.91 + 97 + Math.sin(t * 0.14 + i) * 23) % H;
      alpha(0.13 + 0.15 * (0.5 + 0.5 * Math.sin(t * 0.8 + i)), () =>
        dot(x, y, i % 5 === 0 ? 2 : 1, i % 3 ? C.purple : C.mint),
      );
    }
  }
  function global(t, idx) {
    alpha(0.7, () => line(84, 98, 1836, 98, "#64678555"));
    c.save();
    c.translate(92, 61);
    c.rotate(Math.PI / 4);
    rr(-9, -9, 18, 18, 4, C.purple);
    c.restore();
    txt("Lumo", 117, 71, 28, C.white, 600, latin);
    txt("YOUR IDEAS. IN GOOD COMPANY.", 242, 68, 13, "#aaa8bd", 400, mono);
    txt(
      `${String(idx + 1).padStart(2, "0")} / ${String(scenes.length).padStart(2, "0")}     ${scenes[idx].label}`,
      1836,
      68,
      14,
      "#aaa8bd",
      400,
      mono,
      "right",
    );
    txt("LUMO.ORG.CN", 1836, 1062, 13, "#999bb2", 500, mono, "right");
    txt("AI WORKBENCH  /  LOCAL FIRST", 84, 1062, 13, "#999bb2", 400, mono);
    line(0, 1077, W, 1077, "#303047", 6);
    const g = c.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, C.purple);
    g.addColorStop(1, C.mint);
    line(0, 1077, W * clamp(t / duration), 1077, g, 6);
  }
  function frame(img, x, y, w, h, t, delay = 0.4) {
    const p = enter(t, delay, 1.1),
      dy = (1 - p) * 36;
    alpha(p, () => {
      shadow(() => rr(x - 12, y - 12 + dy, w + 24, h + 24, 28, "#0b0c18", "#7e79a96b", 1.5));
      c.save();
      c.beginPath();
      c.roundRect(x, y + dy, w, h, 16);
      c.clip();
      c.drawImage(img, x, y + dy, w, h);
      c.restore();
      rr(x, y + dy, w, h, 16, null, "#ffffff35");
    });
    return p;
  }
  function highlight(x, y, w, h, t, start, end) {
    const a = enter(t, start, 0.45) * (1 - smooth((t - end) / 0.5));
    alpha(a, () => {
      c.save();
      c.shadowBlur = 22;
      c.shadowColor = C.purple;
      rr(x, y, w, h, 12, "#aa9bff13", C.purple, 3);
      c.restore();
    });
  }
  function cursor(x, y, a = 1, click = 0) {
    alpha(a, () => {
      if (click > 0) {
        alpha(1 - click, () => {
          c.beginPath();
          c.arc(x, y, 12 + click * 35, 0, Math.PI * 2);
          c.lineWidth = 3;
          c.strokeStyle = C.purple;
          c.stroke();
        });
      }
      c.save();
      c.translate(x, y);
      c.shadowBlur = 10;
      c.shadowColor = "#0008";
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(1, 30);
      c.lineTo(9, 23);
      c.lineTo(17, 38);
      c.lineTo(24, 34);
      c.lineTo(16, 20);
      c.lineTo(27, 19);
      c.closePath();
      c.fillStyle = "#eeeefa";
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = "#111326";
      c.stroke();
      c.restore();
    });
  }
  function route(points, p, color = C.purple, dots = true) {
    c.save();
    c.beginPath();
    c.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) c.lineTo(...points[i]);
    c.strokeStyle = "#484c666b";
    c.lineWidth = 2;
    c.stroke();
    const n = points.length - 1,
      f = clamp(p) * n,
      k = Math.min(n - 1, Math.floor(f));
    c.beginPath();
    c.moveTo(...points[0]);
    for (let i = 1; i <= k; i++) c.lineTo(...points[i]);
    c.lineTo(
      lerp(points[k][0], points[k + 1][0], f - k),
      lerp(points[k][1], points[k + 1][1], f - k),
    );
    c.strokeStyle = color;
    c.lineWidth = 3;
    c.stroke();
    if (dots && p > 0 && p < 1) {
      c.shadowBlur = 15;
      c.shadowColor = color;
      dot(
        lerp(points[k][0], points[k + 1][0], f - k),
        lerp(points[k][1], points[k + 1][1], f - k),
        5,
        color,
      );
    }
    c.restore();
  }

  function opening(t) {
    c.save();
    c.globalAlpha = 0.025;
    txt("LUMO", -30, 955, 475, C.white, 700, latin);
    c.restore();
    orb(t, 1430, 510, 290);
    const p = enter(t, 0.6, 1.8);
    alpha(p, () => {
      const f = 1 + 0.017 * Math.sin(t * 0.8);
      const sz = 690 * f;
      glow(1440, 790, 240, "#9b7dce", 0.14);
      c.save();
      c.translate(1440, 515 + Math.sin(t * 1.2) * 9 + (1 - p) * 80);
      c.rotate(Math.sin(t * 0.45) * 0.018);
      shadow(() => c.drawImage(imgs.mascot, -sz / 2, -sz / 2, sz, sz), 26);
      c.restore();
    });
    kicker("YOUR AI WORKBENCH", 105, 240, t);
    alpha(enter(t, 0.1, 1.1), () => txt("Lumo", 96, 415, 180, C.white, 600, latin));
    revealText("把想法，交给你和", 105, 552, 68, t, 0.55);
    revealText("你的 AI 团队。", 105, 645, 78, t, 0.78, C.purple);
    body(["连接 Agent、知识与工具", "让灵感在同一个工作台成为现实"], 108, 748, t, 1.2, 27);
    alpha(enter(t, 1.8), () => {
      pill("本地优先", 108, 844, 180, C.mint);
      pill("自由选择", 306, 844, 180, C.purple);
    });
    alpha(enter(t, 2.1), () =>
      txt("A LITTLE SPARK. A NEW POSSIBILITY.", 1440, 926, 14, "#acacc3", 400, mono, "center"),
    );
  }

  function purpose(t) {
    kicker("DESIGNED FOR THE WAY YOU WORK", 105, 245, t);
    title(["创造的时间，", "不该花在切换上。"], 105, 357, t, 66);
    body(
      ["Lumo 的初衷很简单：", "把对话、资料和工具连接起来，", "让工作围绕任务，持续向前。"],
      108,
      566,
      t,
      0.75,
      27,
    );
    const merge = smooth((t - 3.4) / 2);
    const cards = [
      ["对话", "需求与灵感", 1020, 195, C.purple],
      ["资料", "文件与上下文", 1280, 425, C.mint],
      ["工具", "执行与交付", 1045, 680, "#f0d29b"],
    ];
    cards.forEach((a, i) => {
      const x = lerp(a[2], 1190, merge),
        y = lerp(a[3], 425, merge),
        p = enter(t, 0.2 + i * 0.18);
      alpha(p * (1 - merge), () => {
        shadow(() => rr(x, y + (1 - p) * 20, 440, 160, 24, "#171b30", a[4] + "66"));
        rr(x + 26, y + 28, 52, 52, 15, a[4] + "20", a[4] + "70");
        dot(x + 52, y + 54, 7, a[4]);
        txt(a[0], x + 105, y + 65, 31, C.white, 600);
        txt(a[1], x + 105, y + 111, 23, C.muted);
        txt(`0${i + 1}`, x + 402, y + 42, 14, a[4], 400, mono, "right");
      });
    });
    alpha(smooth((t - 4.5) / 1), () => {
      frame(imgs.workbench, 930, 243, 850, 555, 2);
      const a = enter(t, 5.3);
      alpha(a, () => {
        rr(1075, 845, 560, 64, 32, "#25253e", C.purple + "88");
        txt("一个任务，一个连贯的工作现场", 1355, 887, 25, C.white, 500, font, "center");
      });
    });
    alpha(enter(t, 6.4), () => {
      line(810, 520, 902, 520, C.purple, 2);
      dot(902, 520, 5, C.mint);
    });
  }

  function workbench(t) {
    kicker("START WITH A TASK", 105, 230, t);
    title(["任务，是", "一切的起点。"], 105, 342, t, 64);
    body(["一句话，开始一项工作。", "选择 Agent，带上项目和资料。"], 108, 552, t, 0.7, 25);
    const steps = ["描述目标", "补充上下文", "检查过程与结果"];
    const active = t < 4.5 ? 0 : t < 7 ? 1 : 2;
    steps.forEach((s, i) =>
      alpha(enter(t, 1 + i * 0.18), () => {
        dot(121, 668 + i * 76, 15, i <= active ? C.purple : "#2c3045");
        txt(
          String(i + 1),
          121,
          674 + i * 76,
          16,
          i <= active ? "#101124" : "#888ca6",
          600,
          mono,
          "center",
        );
        txt(s, 154, 677 + i * 76, 26, i <= active ? C.white : C.muted, i === active ? 600 : 400);
        if (i < 2) line(121, 690 + i * 76, 121, 719 + i * 76, "#50506c", 1);
      }),
    );
    const x = 657,
      y = 182,
      w = 1160,
      h = 757,
      s = w / 1440;
    const p = frame(imgs.workbench, x, y, w, h, t, 0.45);
    if (p > 0.999) {
      const sent = t >= 4.9;
      // Reveal the real screenshot's answer progressively after the simulated send.
      if (!sent) {
        rr(x + 653 * s, y + 115 * s, 625 * s, 80 * s, 10, "#fff");
      }
      const answerReveal = smooth((t - 5.45) / 3.3);
      if (answerReveal < 1) {
        rr(
          x + 470 * s,
          y + (211 + 330 * answerReveal) * s,
          825 * s,
          (355 * (1 - answerReveal) + 10) * s,
          4,
          "#fff",
        );
      }
      if (!sent) {
        rr(x + 504 * s, y + 802 * s, 680 * s, 50 * s, 0, "#fff");
        const prompt = "为一个轻量 Agent 工作台制定三步开发计划";
        const n = Math.floor(clamp((t - 1.55) / 2.7) * prompt.length);
        txt(
          prompt.slice(0, n) + (Math.floor(t * 2) % 2 ? "│" : ""),
          x + 517 * s,
          y + 831 * s,
          17 * s,
          "#343441",
          400,
        );
      }
      highlight(x + 493 * s, y + 785 * s, 768 * s, 130 * s, t, 1.5, 4.7);
      highlight(x + 477 * s, y + 275 * s, 803 * s, 230 * s, t, 7.7, 11.6);
      const move = smooth((t - 3.8) / 0.85);
      const cx = lerp(x + 705 * s, x + 1230 * s, move),
        cy = lerp(y + 829 * s, y + 891 * s, move);
      const a = enter(t, 1.2) * (1 - smooth((t - 5.4) / 0.7));
      cursor(cx, cy, a, clamp((t - 4.65) / 0.55));
      alpha(enter(t, 9.4), () => {
        rr(x + 135, y + 465, 835, 72, 20, "#15172dea", C.purple + "80");
        txt("需求  →  实现  →  验收", x + 552, y + 512, 29, C.white, 500, font, "center");
      });
    }
    alpha(enter(t, 0.7), () =>
      txt(
        "桌面工作台 · 实际界面 / 输入与高亮为演示动画",
        1815,
        149,
        17,
        C.muted,
        400,
        font,
        "right",
      ),
    );
    alpha(enter(t, 11.3), () => pill("过程可见，交付可查", 970, 858, 425, C.mint));
  }

  function knowledge(t) {
    const x = 95,
      y = 199,
      w = 1100,
      h = 718,
      s = w / 1440;
    const p = frame(imgs.knowledge, x, y, w, h, t, 0.3);
    alpha(enter(t, 0.55), () => txt("知识空间 · 实际界面", x, 159, 17, C.muted));
    kicker("02 / CONTEXT THAT GROWS", 1271, 252, t);
    title(["让知识，", "成为下一步", "的起点。"], 1267, 357, t, 61);
    body(["导入资料，按需检索。", "沉淀笔记，再交给 Agent。"], 1271, 680, t, 0.9, 25);
    if (p > 0.999) {
      const move = smooth((t - 2.6) / 2.7);
      cursor(
        lerp(x + 1337 * s, x + 1302 * s, move),
        lerp(y + 94 * s, y + 895 * s, move),
        enter(t, 1.1) * (1 - smooth((t - 7.1) / 0.8)),
        clamp((t - 5.5) / 0.6),
      );
      highlight(x + 1316 * s, y + 72 * s, 98 * s, 40 * s, t, 1.1, 3.3);
      highlight(x + 847 * s, y + 285 * s, 510 * s, 435 * s, t, 3.8, 6.4);
      highlight(x + 1252 * s, y + 878 * s, 106 * s, 38 * s, t, 5.4, 8.8);
    }
    alpha(enter(t, 7.1), () => {
      pill("资料", 1270, 815, 128, C.mint);
      txt("→", 1419, 850, 24, C.muted);
      pill("行动", 1460, 815, 144, C.purple);
    });
  }

  function teamCard(x, y, title, desc, index, t, color) {
    const p = enter(t, 0.45 + index * 0.18);
    const stage = Math.floor((t - 1.2) / 2.6);
    const done = stage > index,
      active = stage === index;
    alpha(p, () => {
      y += (1 - p) * 30;
      shadow(
        () =>
          rr(
            x,
            y,
            415,
            151,
            24,
            active ? "#20233c" : "#151a2d",
            active ? color + "aa" : "#3b4059",
            1.4,
          ),
        30,
      );
      rr(x + 22, y + 23, 47, 47, 15, color + "20", color + "66");
      txt(["P", "D", "E", "Q"][index], x + 46, y + 55, 23, color, 600, latin, "center");
      txt(title, x + 88, y + 56, 29, C.white, 600);
      txt(desc, x + 25, y + 109, 22, C.muted);
      const status = done ? "已完成" : active ? "进行中" : "等待依赖";
      dot(x + 318, y + 45, 4, done ? C.mint : active ? C.purple : "#61667f");
      txt(status, x + 333, y + 51, 16, done ? C.mint : active ? C.purple : C.muted, 500);
      if (active) {
        const q = clamp((t - 1.2) / 2.6 - index);
        rr(x + 25, y + 130, 365, 3, 2, "#31364e");
        rr(x + 25, y + 130, 365 * q, 3, 2, color);
      }
    });
  }
  function team(t) {
    kicker("03 / YOUR AI TEAM", 105, 240, t);
    title(["一个人的灵感，", "一支团队推进。"], 105, 354, t, 64);
    body(["为不同角色选择 Agent 与模型。", "职责、依赖与交接，一目了然。"], 108, 563, t, 0.7, 25);
    alpha(enter(t, 1), () => {
      pill("Codex", 108, 674, 198, C.purple);
      pill("Claude Code", 108, 746, 278, "#e9c79f");
      pill("Gemini CLI", 108, 818, 260, C.mint);
    });
    glow(1330, 540, 540, "#7966bc", 0.19);
    const paths = [
      [
        [1225, 307],
        [1280, 307],
        [1280, 404],
        [1320, 404],
      ],
      [
        [1527, 479],
        [1527, 547],
        [1005, 547],
        [1005, 585],
      ],
      [
        [1213, 660],
        [1265, 660],
        [1265, 803],
        [1320, 803],
      ],
    ];
    paths.forEach((p, i) => route(p, clamp((t - 2 - i * 2.6) / 2.4), i === 1 ? C.mint : C.purple));
    alpha(enter(t, 0.3), () => txt("协作流程示意", 1736, 178, 18, C.muted, 400, font, "right"));
    teamCard(810, 230, "产品规划", "明确目标与验收条件", 0, t, C.purple);
    teamCard(1320, 330, "设计体验", "组织方案与界面细节", 1, t, "#dfc1fa");
    teamCard(798, 585, "工程实现", "执行任务并整理产物", 2, t, C.mint);
    teamCard(1320, 730, "测试与审阅", "验证结果，完成交接", 3, t, "#edd29c");
    alpha(enter(t, 11.6), () => {
      pill("职责清楚 · 进展可查", 1020, 915, 493, C.mint);
    });
  }

  function mobile(t) {
    kicker("04 / STAY CONNECTED", 105, 241, t);
    title(["灵感不会等你", "回到电脑前。"], 105, 354, t, 67);
    body(["连接在线桌面，查看进度。", "补充要求，让工作接着向前。"], 108, 565, t, 0.7, 27);
    const p = enter(t, 0.4, 1.2),
      x = 1283,
      y = 160 + Math.sin(t * 0.9) * 5,
      w = 344,
      h = 744;
    orb(t, 1455, 535, 230);
    alpha(p, () => {
      c.save();
      c.translate(1455, 532 + (1 - p) * 80);
      c.rotate(0.035 * Math.sin(t * 0.24));
      c.translate(-1455, -532);
      shadow(() => rr(x - 17, y - 17, w + 34, h + 34, 46, "#151a2a", "#a49ed193", 2));
      c.save();
      c.beginPath();
      c.roundRect(x, y, w, h, 32);
      c.clip();
      c.drawImage(imgs.mobile, x, y, w, h);
      c.restore();
      rr(x, y, w, h, 32, null, "#ffffff55");
      rr(x + w + 18, y + 130, 4, 64, 2, "#9a91b4");
      rr(x - 21, y + 90, 4, 39, 2, "#9a91b4");
      c.restore();
    });
    alpha(enter(t, 1), () => {
      shadow(() => rr(108, 686, 725, 153, 25, "#151a2e", "#4e586d"));
      rr(137, 717, 73, 58, 9, null, C.mint, 2);
      line(174, 775, 174, 789, C.mint, 2);
      line(155, 789, 193, 789, C.mint, 2);
      txt("我的桌面", 242, 743, 26, C.white, 500);
      dot(246, 782, 4, C.mint);
      txt("已连接 · 正在同步会话进度", 262, 790, 20, C.muted);
      alpha(0.65 + 0.35 * Math.sin(t * 2), () => dot(775, 726, 5, C.mint));
      const q = (t * 0.22) % 1;
      route(
        [
          [845, 760],
          [1017, 760],
          [1017, 533],
          [1232, 533],
        ],
        q,
        C.mint,
      );
    });
    alpha(enter(t, 1.7), () => txt("远程连接需要电脑在线，并运行 Lumo", 108, 901, 21, "#898fa8"));
    alpha(enter(t, 5), () => {
      pill("同一会话，继续沟通", 1300, 914, 340, C.mint);
    });
  }

  function local(t) {
    kicker("THE PRINCIPLE BEHIND LUMO", 105, 242, t);
    title(["本地优先，", "边界清晰。"], 105, 359, t, 74);
    body(
      ["会话、知识索引与产物保存在自己的设备。", "模型与工具自由选择，操作范围由你掌握。"],
      108,
      586,
      t,
      0.8,
      26,
    );
    alpha(enter(t, 1.1), () => {
      pill("本地优先", 108, 736, 194, C.mint);
      pill("权限可控", 322, 736, 194, C.purple);
    });
    alpha(enter(t, 2.4), () =>
      txt("调用外部模型时，相关上下文按你的配置发送。", 108, 862, 20, "#888fa9"),
    );
    const p = enter(t, 0.5, 1.2);
    alpha(p, () => {
      glow(1430, 505, 450, "#6668a2", 0.28);
      dashedRing(1430, 515, 325, 325, t, 0.3);
      dashedRing(1430, 515, 280, 200, -t, 0.18);
      c.save();
      c.translate(1430, 520 + (1 - p) * 40);
      c.beginPath();
      c.moveTo(0, -187);
      c.lineTo(141, -134);
      c.lineTo(141, 8);
      c.bezierCurveTo(141, 104, 59, 163, 0, 192);
      c.bezierCurveTo(-59, 163, -141, 104, -141, 8);
      c.lineTo(-141, -134);
      c.closePath();
      const g = c.createLinearGradient(-160, -180, 160, 200);
      g.addColorStop(0, "#393456");
      g.addColorStop(1, "#172f3b");
      c.fillStyle = g;
      c.fill();
      c.strokeStyle = C.mint + "bb";
      c.lineWidth = 2.5;
      c.stroke();
      rr(-71, -31, 142, 92, 14, "#10202a", "#c5fff0a0", 2);
      c.beginPath();
      c.arc(0, -31, 42, Math.PI, 0);
      c.strokeStyle = C.mint;
      c.lineWidth = 6;
      c.stroke();
      dot(0, 10, 8, C.mint);
      rr(-3, 10, 6, 23, 3, C.mint);
      txt("YOUR DEVICE", 0, 128, 17, C.mint, 500, mono, "center");
      c.restore();
      const nodes = [
        ["会话", 1155, 210, C.purple],
        ["产物", 1590, 440, C.mint],
        ["知识索引", 1135, 755, "#ead3a2"],
      ];
      nodes.forEach((a, i) =>
        alpha(enter(t, 1.1 + i * 0.6), () => {
          const xx = a[1] + 98,
            yy = a[2] + 26;
          const vx = 1430 - xx,
            vy = 515 - yy;
          const len = Math.hypot(vx, vy);
          const end = [1430 - (vx / len) * 175, 515 - (vy / len) * 175];
          route([[xx, yy], end], clamp((t - 1.5 - i * 0.7) / 1.2), a[3]);
          pill(a[0], a[1], a[2], 196, a[3]);
        }),
      );
    });
  }

  function closing(t) {
    orb(t, 1455, 508, 276);
    alpha(enter(t, 0.35, 1.2), () => {
      c.save();
      c.translate(1450, 505 + Math.sin(t) * 8);
      c.rotate(-0.025 + Math.sin(t * 0.45) * 0.018);
      shadow(() => c.drawImage(imgs.mascot, -325, -325, 650, 650));
      c.restore();
    });
    kicker("FROM IDEA TO DELIVERY", 105, 242, t);
    alpha(enter(t, 0.1), () => txt("Lumo", 96, 420, 170, C.white, 600, latin));
    revealText("让想法，成为现实。", 105, 565, 71, t, 0.5);
    body(["少一点切换，多一点创造。"], 108, 642, t, 0.8, 29);
    alpha(enter(t, 1.2), () => {
      const g = c.createLinearGradient(105, 0, 582, 0);
      g.addColorStop(0, "#b5a9ff");
      g.addColorStop(1, "#99c2e3");
      shadow(() => rr(105, 727, 466, 84, 42, g, null), 20);
      txt("立即探索 Lumo", 146, 782, 29, "#151628", 600);
      txt("↗", 512, 782, 33, "#151628", 500, latin);
      txt("lumo.org.cn", 109, 870, 30, C.white, 500, latin);
      txt("macOS · Windows · 移动连接", 109, 918, 21, C.muted);
    });
    alpha(enter(t, 1.7), () => {
      rr(745, 728, 168, 168, 18, "#fff");
      c.drawImage(imgs.qr, 753, 736, 152, 152);
      txt("扫码下载", 829, 928, 19, C.muted, 400, font, "center");
    });
    alpha(enter(t, 2), () =>
      txt("YOUR IDEAS. IN GOOD COMPANY.", 1455, 926, 14, "#aaa8c3", 400, mono, "center"),
    );
  }

  // V2: a denser narrative with actual plugin, memory and notification UIs.
  function smallCard(x, y, w, h, label, sub, color = C.purple, t = 3, delay = 0) {
    const p = enter(t, delay, 0.55);
    alpha(p, () => {
      y += (1 - p) * 20;
      shadow(() => rr(x, y, w, h, 22, "#161b30", color + "75"), 25);
      dot(x + 25, y + 31, 4, color);
      txt(label, x + 44, y + 41, 27, C.white, 600);
      if (sub) txt(sub, x + 25, y + 83, 20, C.muted);
    });
  }
  function shotNote(label, x, y, t, align = "left") {
    alpha(enter(t, 0.3), () => txt(label, x, y, 16, C.muted, 400, font, align));
  }

  function agentsV2(t) {
    kicker("ONE PLACE. YOUR AGENTS.", 105, 219, t);
    title(["统一管理，", "保留你的选择。"], 105, 329, t, 65);
    body(["账号、模型、权限与执行协议，", "在同一个工作台集中配置。"], 108, 548, t, 0.45, 26);
    alpha(enter(t, 0.8), () => {
      pill("多 Agent", 108, 682, 205, C.purple);
      pill("多账号", 333, 682, 205, C.mint);
      pill("自选模型", 108, 758, 205, "#ebd2a3");
      pill("统一配置", 333, 758, 205, C.purple);
    });
    const labels = [
      ["Codex", "原生协议", "#a99bff"],
      ["Claude Code", "原生协议", "#edcba2"],
      ["Gemini CLI", "ACP", C.mint],
      ["OpenCode", "ACP", "#c6b8ff"],
      ["Cursor", "ACP", "#bbd4f6"],
      ["Kimi / Qwen", "ACP", "#e7c5d9"],
    ];
    labels.forEach((a, i) => {
      const col = i % 2,
        row = Math.floor(i / 2);
      smallCard(800 + col * 494, 189 + row * 207, 452, 160, a[0], a[1], a[2], t, 0.15 + i * 0.12);
    });
    alpha(enter(t, 1.4), () => {
      rr(800, 840, 946, 78, 24, "#20223b", "#77729b77");
      txt("AGENT  ×  ACCOUNT  ×  MODEL  ×  PROTOCOL", 1273, 889, 20, C.mint, 500, mono, "center");
    });
  }

  function capabilitiesV2(t) {
    kicker("COMPOSE YOUR CAPABILITIES", 105, 220, t);
    title(["把能力，", "组织成工作方式。"], 105, 330, t, 65);
    body(
      ["Skills 记录方法，MCP 连接工具。", "规则、知识与插件随任务按需组合。"],
      108,
      549,
      t,
      0.5,
      26,
    );
    const cx = 1350,
      cy = 535;
    dashedRing(cx, cy, 325, 295, t, 0.25);
    glow(cx, cy, 430, "#7262aa", 0.23);
    const nodes = [
      ["Skills", "可复用方法", 925, 181, C.purple],
      ["MCP", "外部工具", 1446, 181, C.mint],
      ["规则", "项目约定", 925, 690, "#e4c6a3"],
      ["知识库", "相关资料", 1446, 690, "#d0baf5"],
    ];
    nodes.forEach((a, i) => {
      const px = a[2] + 150,
        py = a[3] + 70;
      alpha(enter(t, 0.2 + i * 0.12), () =>
        route(
          [
            [px, py],
            [lerp(px, cx, 0.45), cy],
            [cx, cy],
          ],
          clamp((t - 0.4 - i * 0.2) / 1.5),
          a[4],
        ),
      );
      smallCard(a[2], a[3], 310, 140, a[0], a[1], a[4], t, 0.2 + i * 0.12);
    });
    alpha(enter(t, 0.35), () => {
      shadow(() => rr(cx - 137, cy - 87, 274, 174, 42, "#252541", C.purple, 2));
      txt("Lumo", cx, cy + 2, 58, C.white, 600, latin, "center");
      txt("按需发现与调用", cx, cy + 49, 22, C.mint, 500, font, "center");
    });
    alpha(enter(t, 1.6), () => pill("统一能力管理 · 按任务组合", 1090, 889, 545, C.mint));
    shotNote("能力关系示意", 1745, 147, t, "right");
  }

  function memoryV2(t) {
    kicker("REMEMBER. RECALL. IMPROVE.", 105, 211, t);
    title(["从经验中学习，", "下一次更懂你。"], 105, 324, t, 61);
    body(
      ["自动积累长期偏好与项目经验，", "按需召回，把反馈带入下一次工作。"],
      108,
      544,
      t,
      0.5,
      25,
    );
    const x = 700,
      y = 181,
      w = 1110,
      h = 771;
    frame(imgs.memory, x, y, w, h, t, 0.2);
    shotNote("会话记忆 · 产品界面 / 示例数据", 1810, 147, t, "right");
    highlight(x + 540, y + 300, 305, 285, t, 2, 5.9);
    const labels = ["积累", "召回", "行动", "反馈"];
    labels.forEach((s, i) =>
      alpha(enter(t, 0.8 + i * 0.2), () => {
        const yy = 685 + i * 62;
        dot(125, yy - 8, 11, i === Math.floor(t / 1.6) % 4 ? C.mint : C.purple);
        txt(s, 154, yy, 24, C.white, 500);
        if (i < 3) {
          line(125, yy + 8, 125, yy + 36, "#555c78", 1);
        }
      }),
    );
    alpha(enter(t, 2.5), () => {
      rr(1060, 784, 641, 115, 22, "#15192ef2", "#a99bff99");
      txt("来源可查 · 偏好自动收录", 1090, 830, 27, C.white, 600);
      txt("推断内容确认后参与召回", 1090, 870, 21, C.muted);
    });
  }

  function workflowV2(t) {
    workbench(t * 1.85);
    alpha(enter(t, 2.9, 0.55), () => {
      rr(712, 655, 1053, 145, 23, "#14182ef4", "#8c83b9aa");
      txt("角色协作流程示意", 740, 692, 17, C.muted);
      const stages = ["产品规划", "设计体验", "工程实现", "测试与复核"];
      stages.forEach((s, i) => {
        const x = 744 + i * 254;
        rr(x, 714, 215, 57, 16, "#242741", i <= Math.floor((t - 3) * 1.1) ? C.mint : C.line);
        txt(s, x + 107, 751, 23, C.white, 500, font, "center");
        if (i < 3) txt("→", x + 234, 751, 24, C.purple, 500, latin, "center");
      });
    });
  }

  function requirementsV2(t) {
    kicker("PLUGIN / REQUIREMENTS", 105, 218, t);
    title(["把需求写清楚，", "再一起向前。"], 105, 330, t, 63);
    body(["需求空间：文档、段落讨论、", "会话关联与交付状态，一处跟进。"], 108, 549, t, 0.45, 25);
    const x = 700,
      y = 194,
      w = 1110,
      h = 711;
    alpha(1 - smooth((t - 3.1) / 0.5), () => frame(imgs.requirements, x, y, w, h, t, 0.2));
    alpha(smooth((t - 3.1) / 0.5), () => frame(imgs.requirementsGantt, x, y, w, 694, t, 0.2));
    shotNote("需求空间 · 产品界面 / 示例文档", 1810, 154, t, "right");
    highlight(x + 45, y + 59, 785, 95, t, 1.1, 2.7);
    highlight(x + 84, y + 162, 685, 350, t, 2.1, 2.9);
    highlight(x + 165, y + 320, 792, 125, t, 3.8, 6.8);
    alpha(enter(t, 0.9), () => {
      pill("目标与验收", 108, 701, 268, C.purple);
      pill("段落讨论", 108, 775, 235, C.mint);
      pill("状态流转", 108, 849, 235, "#ecd19f");
    });
  }

  function designV2(t) {
    const x = 96,
      y = 182,
      w = 1120,
      h = 718;
    frame(imgs.design, x, y, w, h, t, 0.2);
    shotNote("Design · 产品界面 / 示例设计", x, 148, t);
    kicker("PLUGIN / DESIGN", 1281, 241, t);
    title(["让设计，", "参与协作。"], 1277, 350, t, 66);
    body(
      ["读取、编辑设计稿。", "管理图层与设计系统，", "用真实预览核对效果。"],
      1281,
      566,
      t,
      0.45,
      25,
    );
    highlight(x + 69, y + 59, 137, 258, t, 1.2, 2.7);
    highlight(x + 248, y + 171, 666, 446, t, 2.7, 5.1);
    cursor(
      lerp(x + 421, x + 1020, smooth((t - 1.5) / 2.2)),
      lerp(y + 318, y + 51, smooth((t - 1.5) / 2.2)),
      enter(t, 0.9) * (1 - smooth((t - 5.4) / 0.5)),
      clamp((t - 3.8) / 0.5),
    );
    alpha(enter(t, 3.9), () => {
      rr(1281, 792, 476, 94, 24, "#1e253a", "#b5f3e599");
      txt("编辑 → 预览 → 复核", 1519, 851, 26, C.mint, 600, font, "center");
    });
  }

  function ecosystemV2(t) {
    kicker("GROW YOUR WORKSPACE", 105, 182, t);
    revealText("专业工作环境，按需扩展。", 105, 272, 65, t, 0.1);
    body(["六类插件覆盖从需求到交付的工作链路"], 108, 331, t, 0.4, 25);
    const data = [
      ["需求空间", "文档 · 讨论 · 流转", C.purple],
      ["Design", "图层 · 设计系统 · 预览", "#d0baf4"],
      ["知识空间", "资料 · 检索 · 笔记", C.mint],
      ["部署空间", "服务器 · 环境 · 运维", "#bbd8f4"],
      ["AgentPlay", "执行轨迹 · 回放 · 分析", "#ebcaa0"],
      ["团队执行台", "任务分工 · 共享交接", "#c5ccff"],
    ];
    data.forEach((a, i) => {
      const col = i % 3,
        row = Math.floor(i / 3),
        x = 105 + col * 575,
        y = 402 + row * 211;
      smallCard(x, y, 540, 179, a[0], a[1], a[2], t, 0.15 + i * 0.09);
      alpha(0.45 + 0.3 * Math.sin(t * 0.7 + i), () => {
        for (let k = 0; k < 8; k++)
          line(
            x + 28 + k * 29,
            y + 142,
            x + 28 + k * 29,
            y + 142 - (6 + 18 * Math.abs(Math.sin(k + i + t))),
            a[2],
            2,
          );
      });
    });
    alpha(enter(t, 2.2), () => {
      rr(105, 845, 1690, 83, 25, "#20213b", "#8d88b766");
      txt("内置办公交付", 135, 897, 25, C.white, 600);
      txt("Word  /  PowerPoint  /  Excel  ·  生成与预览", 597, 897, 28, C.mint, 500, latin);
    });
  }

  function multiclientV2(t) {
    kicker("MULTIPLE ENTRANCES. ONE WORKSPACE.", 105, 210, t);
    title(["多端接入，", "工作跨端继续。"], 105, 320, t, 63);
    body(
      ["手机连接在线桌面，多电脑分工。", "外部客户端通过授权 MCP 接口，", "派发、查询和停止任务。"],
      108,
      532,
      t,
      0.5,
      25,
    );
    const nodes = [
      ["手机 / 移动 Web", "会话与审批", 865, 195, C.mint],
      ["其他电脑", "任务分配与结果汇总", 1335, 195, C.purple],
      ["外部 MCP 客户端", "授权后派发 / 查询 / 停止", 1100, 690, "#ebcba3"],
    ];
    const cx = 1320,
      cy = 522;
    nodes.forEach((a, i) => {
      const px = a[2] + 200,
        py = a[3] + 77;
      route(
        [
          [px, py],
          [px, cy],
          [cx, cy],
        ],
        clamp((t - 0.4 - i * 0.3) / 1.4),
        a[4],
      );
      smallCard(a[2], a[3], 400, 153, a[0], a[1], a[4], t, 0.15 + i * 0.15);
    });
    alpha(enter(t, 0.35), () => {
      shadow(() => rr(cx - 196, cy - 66, 392, 132, 30, "#242742", C.purple, 2));
      txt("Lumo 桌面工作台", cx, cy + 10, 34, C.white, 600, font, "center");
    });
    alpha(enter(t, 1.2), () => {
      pill("MCP Streamable HTTP", 108, 753, 430, C.mint);
      txt("按项目与权限授权", 108, 854, 22, C.muted);
      txt("远程任务需要执行电脑在线", 108, 904, 19, "#8f95af");
    });
    shotNote("多端控制关系示意", 1750, 148, t, "right");
  }

  function notificationsV2(t) {
    kicker("NOTIFY. COMMAND. DELIVER.", 105, 195, t);
    title(["结果，送到", "常用的消息里。"], 105, 273, t, 58);
    const channels = [
      ["微信", C.mint],
      ["飞书 / Lark", "#aac4ff"],
      ["企业微信", C.mint],
      ["钉钉", "#b5caff"],
      ["Slack", "#dfb5e9"],
      ["Telegram", "#9ddbe9"],
      ["QQ", "#e7cda4"],
      ["ntfy", "#bfdcb7"],
      ["Webhook", C.purple],
      ["系统通知", "#c7cbdc"],
    ];
    channels.forEach((a, i) => {
      const x = 105 + (i % 2) * 282,
        y = 438 + Math.floor(i / 2) * 91;
      alpha(enter(t, 0.15 + i * 0.075, 0.45), () => {
        rr(x, y, 262, 72, 20, "#1b2036", a[1] + "88");
        dot(x + 24, y + 36, 5, a[1]);
        txt(a[0], x + 44, y + 45, 24, C.white, 500);
      });
    });
    alpha(1 - smooth((t - 4.1) / 0.45), () => {
      frame(imgs.notifications, 790, 190, 1015, 746, t, 0.25);
      shotNote("消息通知 · 产品界面 / 示例配置", 1805, 151, t, "right");
    });
    alpha(enter(t, 4.3), () => {
      pill("定时任务 → 多渠道通知", 920, 370, 635, C.mint);
    });
    const x = 766,
      y = 483,
      w = 1047,
      h = 430;
    alpha(enter(t, 4.3), () => {
      shadow(() => rr(x, y, w, h, 27, "#13192c", "#6d749580"));
      txt("聊天任务控制 · 交互示意", x + 29, y + 43, 17, C.muted);
    });
    alpha(enter(t, 4.6), () => {
      rr(x + 397, y + 69, 615, 73, 19, "#41385c");
      txt("每天 18:00 汇总项目进度，发到飞书群", x + 422, y + 115, 23, C.white);
    });
    alpha(enter(t, 5.3), () => {
      rr(x + 29, y + 166, 818, 84, 19, "#253a3d");
      dot(x + 55, y + 205, 5, C.mint);
      txt("任务完成 · 结果摘要与交付文件名已发送", x + 77, y + 216, 24, C.white, 500);
    });
    alpha(enter(t, 6.8), () => {
      rr(x + 642, y + 272, 370, 64, 17, "#41385c");
      txt("/status   /result   /stop", x + 662, y + 314, 20, C.white, 500, mono);
    });
    alpha(enter(t, 7.5), () => {
      txt("授权的聊天用户 → 派发任务 → 接收结果", x + 29, y + 389, 25, C.mint, 500);
    });
    alpha(enter(t, 1), () => txt("ntfy 与自定义 Webhook 用于通知", 108, 924, 19, "#9199b1"));
  }

  const builders = [
    opening,
    agentsV2,
    capabilitiesV2,
    memoryV2,
    workflowV2,
    requirementsV2,
    designV2,
    ecosystemV2,
    multiclientV2,
    notificationsV2,
    local,
    closing,
  ];
  const cache = document.createElement("canvas");
  cache.width = W;
  cache.height = H;
  const prev = cache.getContext("2d");
  function sceneAt(idx, t) {
    base(t, idx);
    builders[idx](t);
  }
  function render(t) {
    t = clamp(t, 0, duration - 0.00001);
    let idx = 0;
    for (let i = 0; i < scenes.length; i++) {
      if (t >= scenes[i].start) idx = i;
    }
    const localTime = t - scenes[idx].start;
    if (idx > 0 && localTime < 0.34) {
      sceneAt(idx - 1, scenes[idx - 1].duration + localTime);
      prev.drawImage(canvas, 0, 0);
      sceneAt(idx, localTime);
      c.save();
      c.globalAlpha = 1 - smooth(localTime / 0.34);
      c.drawImage(cache, 0, 0);
      c.restore();
    } else sceneAt(idx, localTime);
    global(t, idx);
    const cue = captions.find((s) => t >= s.start && t < s.end);
    if (cue) {
      const p = Math.min(enter(t, cue.start, 0.13), clamp((cue.end - t) / 0.12));
      alpha(p, () => {
        c.font = `500 30px ${font}`;
        const w = c.measureText(cue.text).width + 65;
        rr((W - w) / 2, 977, w, 62, 20, "#090d1eea", "#7c7d9d38");
        txt(cue.text, 960, 1019, 30, "#f5f5fc", 500, font, "center");
      });
    }
    const fade = Math.min(smooth(t / 0.65), 1 - smooth((t - (duration - 0.75)) / 0.75));
    if (fade < 1) {
      c.fillStyle = `rgba(0,0,0,${1 - fade})`;
      c.fillRect(0, 0, W, H);
    }
    window.currentPromoTime = t;
  }
  window.promoReady = Promise.all(
    Object.entries(assets).map(
      ([k, src]) =>
        new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => {
            imgs[k] = im;
            resolve();
          };
          im.onerror = reject;
          im.src = src;
        }),
    ),
  ).then(async () => {
    await document.fonts.ready;
    render(2.3);
    window.renderPromo = (t, format = "jpeg") => {
      render(t);
      return canvas
        .toDataURL(`image/${format}`, format === "jpeg" ? 0.96 : undefined)
        .split(",")[1];
    };
    window.seekPromo = render;
    const audio = document.querySelector("audio");
    const play = document.querySelector("#play"),
      seek = document.querySelector("#seek"),
      time = document.querySelector("#time");
    let playing = false;
    function loop() {
      if (playing) {
        render(audio.currentTime);
        seek.value = audio.currentTime;
        time.textContent = `${Math.floor(audio.currentTime / 60)}:${String(Math.floor(audio.currentTime % 60)).padStart(2, "0")} / 1:29`;
        requestAnimationFrame(loop);
      }
    }
    if (play) {
      play.onclick = async () => {
        if (playing) {
          audio.pause();
          playing = false;
          play.textContent = "▶ 播放";
        } else {
          await audio.play();
          playing = true;
          play.textContent = "Ⅱ 暂停";
          loop();
        }
      };
      seek.max = duration;
      seek.oninput = () => {
        audio.currentTime = Number(seek.value);
        render(audio.currentTime);
      };
      audio.onended = () => {
        playing = false;
        play.textContent = "▶ 播放";
      };
    }
  });
})();
