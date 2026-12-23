import type { RemoteApproval, RemoteWindowFrame, Snapshot } from "@lumo/protocol/remote-types";

type Target = { sessionId: string; messageId: string; name: string; approval: RemoteApproval };
type View = {
  id: string;
  lastRead: number;
  key?: string;
  frame?: RemoteWindowFrame;
  target?: Target;
  timer?: ReturnType<typeof setTimeout>;
};

const WIDTH = 960;
const HEIGHT = 540;
const IDLE_MS = 15000;
const FRAME_INTERVAL = 350;
let controller: View | undefined;

function draw(target?: Target) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw Error("无法绘制审批窗口");
  ctx.fillStyle = "#f6f5f8";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = "#322744";
  ctx.fillRect(0, 0, WIDTH, 58);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 23px system-ui";
  ctx.fillText("Lumo · 审批窗口", 28, 38);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(24, 82, WIDTH - 48, HEIGHT - 106);
  let y = 124;
  let visible = true;
  const text = (value: string, maxY: number, size = 23, mono = false) => {
    ctx.font = `${size}px ${mono ? "monospace" : "system-ui"}`;
    ctx.fillStyle = "#292432";
    // Stop measuring as soon as the visible card fills.
    for (const paragraph of value.split("\n")) {
      let line = "";
      for (const glyph of paragraph) {
        if (line && ctx.measureText(line + glyph).width > WIDTH - 96) {
          if (y > maxY) { visible = false; return; }
          ctx.fillText(line, 48, y);
          y += size + 9;
          line = "";
        }
        line += glyph;
      }
      if (y > maxY) { visible = false; return; }
      ctx.fillText(line, 48, y);
      y += size + 9;
    }
  };
  text(target?.name || "待处理审批", 155, 26);
  if (target) {
    text(target.approval.title || "操作确认", 207, 23);
    if (target.approval.description) text(target.approval.description, 374);
    if (target.approval.command) text(target.approval.command, 405, 21, true);
  } else text("暂无待处理审批", 180);
  const approval = target?.approval;
  const actions: NonNullable<RemoteWindowFrame["actions"]> = [];
  if (approval) {
    // An approval action requires the whole operation to fit in the frame.
    const actionable = visible && !approval.localOnly && !approval.question && !approval.input?.lumo &&
      !!(approval.command || approval.description) &&
      (approval.command?.length ?? 0) < 3000 && (approval.description?.length ?? 0) < 3000;
    if (actionable) {
      for (const [allow, x, label] of [[false, 48, "拒绝"], [true, 198, "允许一次"]] as const) {
        ctx.fillStyle = allow ? "#51366f" : "#625a6f";
        ctx.fillRect(x, 436, 132, 54);
        ctx.fillStyle = "#ffffff";
        ctx.font = "22px system-ui";
        ctx.fillText(label, x + 17, 471);
        actions.push({ allow, x: x / WIDTH, y: 436 / HEIGHT, width: 132 / WIDTH, height: 54 / HEIGHT });
      }
    } else {
      y = 464;
      text(approval.localOnly ? "请在运行任务的电脑上查看并确认" : "请在审批卡查看完整请求并处理", 490, 22);
    }
  }
  const image = canvas.toDataURL("image/jpeg", 0.72);
  if (image.length > 160_000 || !image.startsWith("data:image/jpeg;base64,"))
    throw Error("无法生成大小合适的审批窗口画面");
  return { image, actions, width: WIDTH, height: HEIGHT };
}

export function createApprovalWindow(
  read: () => Snapshot,
  ready: () => Promise<boolean>,
  respond: (args: Record<string, unknown>) => Promise<unknown>,
  onSharing: (sharing: boolean) => void,
) {
  let current: View | undefined;
  const close = () => {
    if (!current) return;
    clearTimeout(current.timer);
    if (controller === current) controller = undefined;
    current = undefined;
    onSharing(false);
  };
  const touch = (view: View) => {
    clearTimeout(view.timer);
    view.timer = setTimeout(close, IDLE_MS);
  };
  const target = () => {
    const session = read().sessions[0];
    const item = session?.pendingApprovals?.[0];
    return item && { sessionId: session.id, name: session.name, ...item };
  };
  const requireReady = async (view: View) => {
    if (!await ready().catch(() => false) || current !== view) {
      if (current === view) close();
      throw Error("电脑锁定、窗口不可见或远程连接已结束，请重新打开窗口");
    }
  };
  async function frame(view: View, after: unknown): Promise<RemoteWindowFrame | null> {
    const now = performance.now();
    if (now - view.lastRead < FRAME_INTERVAL) return null;
    view.lastRead = now;
    await requireReady(view);
    touch(view);
    const next = target();
    const key = JSON.stringify(next ?? null);
    if (!view.frame || key !== view.key) {
      view.frame = { id: view.id, revision: crypto.randomUUID(), ...draw(next) };
      view.target = next;
      view.key = key;
    }
    if (after === view.frame.revision) return null;
    return view.frame;
  }
  return {
    close,
    async request(method: string, args: Record<string, unknown>) {
      if (method === "remote_window_open") {
        if (controller)
          throw Error(controller === current ? "审批窗口已经打开" : "已有一台设备正在查看审批窗口");
        const view: View = { id: crypto.randomUUID(), lastRead: -Infinity };
        controller = current = view;
        touch(view);
        try {
          const result = await frame(view, null);
          onSharing(true);
          return result;
        } catch (error) {
          if (current === view) close();
          throw error;
        }
      }
      const view = current;
      if (!view || args.id !== view.id) throw Error("审批窗口已关闭，请重新打开");
      if (method === "remote_window_close") {
        close();
        return { ok: true };
      }
      if (method === "remote_window_frame") return frame(view, args.revision);
      if (method !== "remote_window_click") throw Error("不支持的窗口操作");
      await requireReady(view);
      const { x, y } = args;
      const action = typeof x === "number" && typeof y === "number" &&
        view.frame?.actions?.find((box) =>
          x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
        );
      if (!action || !view.target || args.revision !== view.frame?.revision ||
          view.key !== JSON.stringify(target() ?? null))
        throw Error("审批画面已变化，或触点不在审批按钮内");
      const { sessionId, messageId, approval } = view.target;
      return respond({ sessionId, messageId, approvalId: approval.id, allow: action.allow });
    },
  };
}
