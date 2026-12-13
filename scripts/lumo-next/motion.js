// Runs inside the original campaign's canvas scaffold, assembled by build.mjs.
function note(s, x, y, t) {
  alpha(enter(t, 0.35), () => txt(s, x, y, 17, C.muted));
}
function chapter(n, titleLines, lines, t) {
  alpha(0.07, () => txt(n, 85, 485, 310, C.purple, 600, latin));
  kicker(`能力进阶 / ${n}`, 105, 235, t);
  title(titleLines, 105, 335, t, 57);
  body(lines, 108, 570, t, 0.8, 25);
}
function card(x, y, w, h, name, desc, t, delay = 0, color = C.purple) {
  const p = enter(t, delay, 0.6);
  alpha(p, () => {
    y += (1 - p) * 18;
    shadow(() => rr(x, y, w, h, 22, "#151b2d", color + "66"), 20);
    dot(x + 28, y + 36, 4, color);
    txt(name, x + 48, y + 46, 27, C.white, 600);
    if (desc) txt(desc, x + 28, y + 91, 21, C.muted);
  });
}
function status(s, x, y, w, t, delay, color = C.mint) {
  alpha(enter(t, delay), () => {
    rr(x, y, w, 55, 15, "#111c2a", color + "66");
    dot(x + 23, y + 28, 4, color);
    txt(s, x + 42, y + 37, 22, color, 500);
  });
}
function imageContain(img, x, y, w, h, t, delay = 0.4) {
  const s = Math.min(w / img.width, h / img.height);
  frame(
    img,
    x + (w - img.width * s) / 2,
    y + (h - img.height * s) / 2,
    img.width * s,
    img.height * s,
    t,
    delay,
  );
}
function openingNext(t) {
  alpha(0.025, () => txt("LUMO", -30, 955, 475, C.white, 700, latin));
  orb(t, 1445, 500, 280);
  alpha(enter(t, 0.4, 1.3), () => {
    c.save();
    c.translate(1440, 510 + Math.sin(t) * 7);
    c.rotate(Math.sin(t * 0.4) * 0.018);
    shadow(() => c.drawImage(imgs.mascot, -325, -325, 650, 650), 28);
    c.restore();
  });
  kicker("LUMO · 能力进阶篇", 105, 235, t);
  revealText("Lumo", 96, 415, 172, t, 0.1, C.white, 600);
  title(["从想法，", "到持续交付。"], 105, 552, t, 73);
  body(["在同一个工作台，让工作继续向前"], 108, 759, t, 1, 28);
  ["直接编码", "规范执行", "任务收件箱"].forEach((s, i) =>
    alpha(enter(t, 1.4 + i * 0.2), () =>
      pill(s, 108 + i * 236, 847, 218, i === 1 ? C.mint : C.purple),
    ),
  );
  note("LUMO / CAPABILITY UPDATE", 1225, 926, t);
}
function editorNext(t) {
  chapter(
    "01",
    ["在文件里，", "把代码写完。"],
    ["查看 · 编辑 · 保存", "与 Agent 的工作连在一起"],
    t,
  );
  const img = t < 3.1 ? imgs.editorBefore : t < 7.1 ? imgs.editorEdit : imgs.editorSaved;
  frame(img, 660, 220, 1160, 725, t);
  note("当前文件工作台真实组件 · 演示项目", 675, 934, t);
  const p = smooth((t - 2.1) / 1.1);
  cursor(
    lerp(1760, 1150, p),
    lerp(860, 700, p),
    enter(t, 1.7) * (1 - smooth((t - 7.4) / 0.5)),
    t > 3 && t < 3.5 ? (t - 3) / 0.5 : 0,
  );
  highlight(720, 665, 860, 74, t, 3.1, 6.5);
  status(
    t < 7.1 ? "继续修改当前文件" : "修改已保存",
    108,
    767,
    355,
    t,
    2,
    t < 7.1 ? C.purple : C.mint,
  );
  alpha(enter(t, 7.5), () => txt("少一次切换，多一段连续的工作。", 108, 887, 22, C.muted));
}
function extensionsNext(t) {
  chapter(
    "01",
    ["熟悉的扩展，", "继续用起来。"],
    ["安装和管理 VS Code 扩展", "按项目选择所需开发能力"],
    t,
  );
  frame(imgs.extensions, 670, 225, 1140, 593, t);
  note("内置扩展运行环境真实界面 · Vue 扩展示例", 685, 853, t);
  ["Vue 语言支持", "C / C++", "Rust"].forEach((s, i) =>
    alpha(enter(t, 1.1 + i * 0.65), () =>
      pill(s, 685 + i * 365, 885, 340, i === 1 ? C.mint : C.purple),
    ),
  );
  status("编码与工具，在同一处", 108, 774, 410, t, 2.1);
  alpha(enter(t, 3), () => txt("所需扩展按项目安装", 108, 885, 22, C.muted));
}
function workflowNext(t) {
  kicker("能力进阶 / 02", 105, 183, t);
  title(["把做对的方法，变成可重复的流程。"], 105, 265, t, 60);
  body(["通过对话或画布编排，明确每一步如何执行"], 108, 325, t, 0.6, 25);
  frame(imgs.workflow, 105, 385, 1050, 571, t);
  note("工作流插件真实界面 · 画布与节点配置", 122, 934, t);
  const steps = [
    ["整理需求", "明确目标与输入"],
    ["执行开发", "角色与工具各司其职"],
    ["审查结果", "按标准复核，再交付"],
  ];
  steps.forEach((s, i) => {
    const y = 401 + i * 156;
    if (i)
      route(
        [
          [1495, y - 43],
          [1495, y],
        ],
        clamp((t - 1.5 - i * 1.25) / 0.8),
        C.mint,
      );
    card(1230, y, 560, 119, s[0], s[1], t, 1.1 + i * 1.25, i === 2 ? C.mint : C.purple);
  });
  note("右侧为执行逻辑示意", 1240, 929, t);
}
function reuseNext(t) {
  chapter(
    "02",
    ["整理一次，", "下次直接用。"],
    ["从会话整理，保存成工作流", "集中管理，按任务复用"],
    t,
  );
  imageContain(imgs.workflowLibrary, 690, 220, 1100, 475, t);
  note("工作流插件真实界面 · 已保存流程管理", 705, 715, t);
  alpha(enter(t, 2.0), () => {
    shadow(() => rr(690, 763, 1100, 146, 24, "#14192c", "#8b7dd577"), 25);
    txt("@ 需求到交付", 728, 818, 28, C.purple, 600);
    const input = "为这次迭代运行已保存的工作流";
    txt(input.slice(0, Math.floor(clamp((t - 2.8) / 2.5) * input.length)), 728, 868, 28, C.white);
    rr(1691, 796, 61, 61, 30, "#a99bff");
    txt("↑", 1721, 840, 35, "#151628", 600, latin, "center");
  });
  alpha(enter(t, 3.8), () => {
    route(
      [
        [120, 760],
        [390, 760],
        [390, 816],
        [120, 816],
      ],
      clamp((t - 4.2) / 2),
      C.mint,
    );
    txt("审查", 130, 737, 25, C.white, 600);
    txt("通过 → 继续交付", 233, 737, 22, C.mint);
    txt("未通过 → 返回修改", 130, 862, 24, C.purple, 500);
  });
  note("对话引用与分支返工示意", 705, 939, t);
}
function sourcesNext(t) {
  kicker("能力进阶 / 03", 105, 194, t);
  title(["各种任务，一个收件箱。"], 105, 283, t, 67);
  body(["把新的工作接进来，也把来源与依据留下来"], 108, 346, t, 0.7, 27);
  const list = [
    ["手动添加", "随手记录待办"],
    ["定时检查", "把发现变成提案"],
    ["Agent 提案", "会话中的后续工作"],
    ["授权聊天渠道", "从消息提出任务"],
    ["MCP / HTTP", "接入外部任务系统"],
  ];
  list.forEach((s, i) => {
    const y = 407 + i * 101;
    const p = clamp((t - 0.8 - i * 0.8) / 0.9);
    card(105, y, 480, 86, s[0], "", t, 0.7 + i * 0.65, i % 2 ? C.mint : C.purple);
    alpha(enter(t, 1 + i * 0.65), () => txt(s[1], 618, y + 51, 22, C.muted));
    route(
      [
        [860, y + 43],
        [946, y + 43],
        [946, 650],
        [1050, 650],
      ],
      p,
      i % 2 ? C.mint : C.purple,
    );
  });
  alpha(enter(t, 1.1), () => {
    shadow(() => rr(1050, 445, 720, 405, 34, "#141a2c", "#9a8ed099"), 35);
    rr(1090, 486, 70, 65, 18, "#282741");
    txt("↓", 1125, 534, 40, C.purple, 500, latin, "center");
    txt("任务收件箱", 1190, 535, 49, C.white, 600);
    txt("待处理", 1095, 600, 23, C.muted);
    ["修复连接反馈", "整理本周发布说明", "复核新一轮交付"].forEach((s, i) => {
      alpha(enter(t, 1.8 + i * 0.9), () => {
        rr(1093, 630 + i * 61, 630, 49, 12, "#1f273b");
        dot(1115, 655 + i * 61, 4, C.mint);
        txt(s, 1135, 664 + i * 61, 24, C.white, 500);
      });
    });
  });
  note("接入与任务汇聚示意 · 确认后开始执行", 1060, 909, t);
}
function executeNext(t) {
  chapter(
    "03",
    ["确认清楚，", "马上推进。"],
    ["核对来源与依据", "补充项目、执行器和说明", "确认后创建执行会话"],
    t,
  );
  frame(imgs.inbox, 655, 205, 1170, 763, t);
  note("任务收件箱真实组件 · 演示任务", 674, 945, t);
  const p = smooth((t - 2.4) / 1.8);
  cursor(
    lerp(1420, 1778, p),
    lerp(590, 936, p),
    enter(t, 1.8) * (1 - smooth((t - 6.5) / 0.5)),
    t > 4.4 && t < 4.9 ? (t - 4.4) / 0.5 : 0,
  );
  status("接收 → 确认 → 发起 → 跟进", 108, 814, 470, t, 1.2);
  if (t > 6) {
    alpha(enter(t, 6, 0.7), () => {
      shadow(() => rr(1360, 272, 335, 660, 38, "#0c0e19", "#9f95ca"), 35);
      c.save();
      c.beginPath();
      c.roundRect(1374, 286, 307, 632, 27);
      c.clip();
      c.drawImage(imgs.mobileInbox, 1374, 286, 307, 664);
      c.restore();
      rr(1475, 294, 105, 18, 9, "#0c0e19");
    });
    status("手机上也能处理", 1060, 838, 302, t, 6.3);
  }
}
function togetherNext(t) {
  kicker("ONE CONTINUOUS WORKSPACE", 105, 215, t);
  title(["把工作，持续推进。"], 105, 324, t, 78);
  const items = [
    ["任务有入口", "收件箱汇聚新的工作"],
    ["执行有流程", "工作流沉淀执行方法"],
    ["代码有落点", "文件工作台直接编码"],
  ];
  items.forEach((s, i) => {
    const x = 105 + i * 586;
    if (i)
      route(
        [
          [x - 52, 621],
          [x - 10, 621],
        ],
        clamp((t - 1.1 - i * 0.55) / 0.6),
        C.mint,
      );
    card(x, 473, 540, 282, s[0], s[1], t, 0.55 + i * 0.4, i === 1 ? C.mint : C.purple);
    alpha(enter(t, 1 + i * 0.4), () =>
      txt(
        ["RECEIVE", "ORCHESTRATE", "BUILD"][i],
        x + 28,
        703,
        34,
        i === 1 ? C.mint : C.purple,
        500,
        latin,
      ),
    );
  });
  body(["从收到工作，到完成交付"], 108, 863, t, 1.7, 31);
}
function closingNext(t) {
  orb(t, 1455, 508, 276);
  alpha(enter(t, 0.35, 1.2), () => {
    c.save();
    c.translate(1450, 505 + Math.sin(t) * 8);
    c.rotate(-0.02 + Math.sin(t * 0.45) * 0.018);
    shadow(() => c.drawImage(imgs.mascot, -325, -325, 650, 650));
    c.restore();
  });
  kicker("LUMO · 能力继续进化", 105, 242, t);
  revealText("Lumo", 96, 420, 170, t, 0.1, C.white, 600);
  revealText("让想法，成为现实。", 105, 565, 71, t, 0.5);
  body(["少一点切换，多一点创造。"], 108, 642, t, 0.8, 29);
  alpha(enter(t, 1.2), () => {
    rr(105, 727, 466, 84, 42, "#b3a6ff");
    txt("探索 Lumo 最新能力", 140, 782, 29, "#151628", 600);
    txt("lumo.org.cn", 109, 870, 30, C.white, 500, latin);
    txt("macOS · Windows · 移动连接", 109, 918, 21, C.muted);
    rr(745, 728, 168, 168, 18, "#fff");
    c.drawImage(imgs.qr, 753, 736, 152, 152);
    txt("扫码下载", 829, 928, 19, C.muted, 400, font, "center");
  });
}
const builders = [
  openingNext,
  editorNext,
  extensionsNext,
  workflowNext,
  reuseNext,
  sourcesNext,
  executeNext,
  togetherNext,
  closingNext,
];
