import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import { pairingLink, encryptPacket, decryptPacket } from "@lumo/protocol";

async function serve(directory) {
  const root = resolve(directory);
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      const file = resolve(root, path === "/" ? "index.html" : "." + path);
      if (!file.startsWith(root + "/")) throw Error("Invalid path");
      const types = {
        ".js": "text/javascript",
        ".html": "text/html",
        ".css": "text/css",
        ".png": "image/png",
        ".ttf": "font/ttf",
      };
      const body = await readFile(file);
      response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, detail) {
  const deadline = Date.now() + 5000;
  while (!(await test())) {
    assert(Date.now() < deadline, detail);
    await wait(25);
  }
}

// Exercise the encrypted local relay with a synthetic desktop. Never capture or control the host.
async function screenHost(config, images) {
  const { server, room, desktopToken, mobileToken, key } = config;
  assert.equal(new URL(server).hostname, "127.0.0.1");
  const socket = new WebSocket(server.replace(/^http/, "ws") + "/v1/relay");
  await once(socket, "open");
  socket.send(JSON.stringify({ type: "auth", role: "desktop", room, token: desktopToken }));
  const [ready] = await once(socket, "message");
  assert.equal(JSON.parse(ready.toString()).type, "ready");
  const send = (value) =>
    socket.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(key, room, value, randomBytes),
      }),
    );
  const calls = [];
  const actions = [];
  let frame;
  let refreshDuringDrag = false;
  const snapshot = {
    sessions: [],
    workspaces: [],
    agents: [],
    device: { id: "screen-fixture", name: "测试电脑" },
    capabilities: ["approval_only_v1", "remote_screen_v1"],
    updated: Date.now(),
  };
  function respond({ method, args }) {
    if (method === "snapshot") return snapshot;
    if (method === "desktop_ping") return { ok: true };
    if (!method.startsWith("remote_")) return null;
    calls.push({ method, args });
    if (method === "remote_screen_open") {
      frame = { id: randomUUID(), revision: "first", width: 960, height: 540, image: images[0] };
      return frame;
    }
    if (method === "remote_screen_close") {
      frame = undefined;
      return { ok: true };
    }
    if (method === "remote_screen_frame") {
      if (refreshDuringDrag) {
        refreshDuringDrag = false;
        frame = { ...frame, revision: "during-drag", image: images[0] };
        return frame;
      }
      if (frame?.revision !== "first") return null;
      frame = { ...frame, revision: "next", image: images[1] };
      return frame;
    }
    if (method === "remote_screen_input") {
      actions.push(args.action);
      return { ok: true };
    }
    return null;
  }
  socket.on("message", (data) => {
    const packet = JSON.parse(data.toString());
    if (packet.type !== "packet") return;
    const message = decryptPacket(key, room, packet.payload);
    if (message.type === "hello") {
      send({ type: "consent", allowed: true, scope: "screen" });
      send({ type: "snapshot", result: snapshot });
    }
    if (message.type === "request")
      send({ type: "response", id: message.id, result: respond(message) });
  });
  return {
    link: pairingLink(server, room, mobileToken, key),
    calls,
    actions,
    refresh() {
      refreshDuringDrag = true;
    },
    revoke() {
      snapshot.capabilities.pop();
      snapshot.updated = Date.now();
      send({ type: "snapshot", result: snapshot });
    },
    close: () => socket.close(),
  };
}

async function verifyScreen(page, host, phone, capture) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const enter = button("控制电脑桌面");
  const picture = page.locator(phone ? '[aria-label="远程电脑桌面"]' : 'img[alt="远程电脑桌面"]');
  const { calls, actions } = host;
  const count = (method) =>
    calls.filter((entry) => entry.method === "remote_screen_" + method).length;
  const closed = async (expected) => {
    await picture.waitFor({ state: "detached" });
    await until(() => count("close") === expected, "viewer did not release the desktop");
    const before = calls.length;
    await wait(550);
    assert.equal(calls.length, before, "screen traffic continued after closing");
  };
  await enter.waitFor();
  assert.equal(await page.getByText(/查看远程审批|全屏查看审批窗口|待处理审批/).count(), 0);
  await wait(500);
  assert.equal(calls.length, 0, "pairing alone must not start a desktop session");
  await enter.click();
  await picture.waitFor();
  await until(() => count("frame") >= 2, "viewer did not poll the next desktop frame");
  const original = await picture.boundingBox();
  assert(original && Math.abs(original.width / original.height - 16 / 9) < 0.03);
  await capture("fit");
  const enlarged = async () => (await picture.boundingBox())?.width > original.width;
  await button("放大").click();
  await until(enlarged, "desktop image did not resize");
  await button("适应屏幕").click();
  await until(
    async () => Math.abs((await picture.boundingBox())?.width - original.width) < 1,
    "desktop did not fit the screen",
  );
  if (phone) {
    await page.setViewportSize({ width: 844, height: 390 });
    await until(enlarged, "desktop image did not resize");
    await capture("landscape");
  }
  const box = await picture.boundingBox();
  const x = box.x + box.width * 0.34;
  const y = box.y + box.height * 0.61;
  const field = page.getByLabel("发送到电脑的文字", { exact: true });
  // The host sees the action before the relay returns its receipt to the controller.
  const ready = () => until(() => field.isEditable(), "input receipt not applied");
  const point = async (kind, label) => {
    if (phone) {
      if (label) await button(label).click();
      await page.touchscreen.tap(x, y);
    } else if (kind === "double") await page.mouse.dblclick(x, y);
    else if (kind === "move") await page.mouse.move(x + 1, y);
    else await page.mouse.click(x, y, { button: kind === "right" ? "right" : "left" });
    await until(() => actions.some((action) => action.kind === kind), "missing " + kind);
    await ready();
    const action = actions.find((action) => action.kind === kind);
    assert(
      Math.abs(action.x - 0.34) < 0.012 && Math.abs(action.y - 0.61) < 0.012,
      "pointer coordinates do not match the image",
    );
  };
  await point("click");
  await point("right", "右键");
  await point("double", "双击");
  await point("move", "移动");
  if (phone) {
    const before = actions.length;
    await button("拖动").click();
    await page.touchscreen.tap(x, y);
    await page.getByText("轻点终点", { exact: true }).waitFor();
    assert.equal(actions.length, before, "choosing the drag origin must not click it");
    host.refresh();
    await until(
      () =>
        calls.some(
          ({ method, args }) => method === "remote_screen_frame" && args.revision === "during-drag",
        ),
      "the phone did not receive the updated desktop during the drag",
    );
    await page.touchscreen.tap(x + 40, y + 25);
  } else {
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 25);
    await page.mouse.up();
  }
  await until(() => actions.some((action) => action.kind === "drag"), "missing drag");
  await ready();
  const drags = actions.filter((action) => action.kind === "drag");
  assert.equal(drags.length, 1);
  const [drag] = drags;
  assert(Math.abs(drag.x - 0.34) < 0.012 && Math.abs(drag.y - 0.61) < 0.012);
  assert(Math.abs((drag.toX - drag.x) * box.width - 40) < 2);
  assert(Math.abs((drag.toY - drag.y) * box.height - 25) < 2);
  if (phone) {
    await button("向下滚动").click();
    await until(() => actions.some((action) => action.kind === "scroll"), "missing scroll");
    await ready();
    await button("回车").click();
  } else {
    // The desktop queue leaves a short gap after the drag before accepting trackpad input.
    await wait(50);
    await page.mouse.wheel(0, 120);
    await until(() => actions.some((action) => action.kind === "scroll"), "missing scroll");
    await ready();
    await button("常用按键").click();
    await page.getByRole("menuitem", { name: "回车", exact: true }).click();
  }
  await until(() => actions.some((action) => action.kind === "key"), "missing key");
  await ready();
  await field.fill("Lumo 桌面测试 42");
  await button("发送文字").click();
  await until(() => actions.some((action) => action.kind === "text"), "missing text");
  assert.deepEqual(
    actions.filter((item) => ["key", "text", "scroll"].includes(item.kind)),
    [
      { kind: "scroll", delta: -3 },
      { kind: "key", key: "Enter" },
      { kind: "text", text: "Lumo 桌面测试 42" },
    ],
  );
  assert.equal(actions.filter((item) => item.kind === "click").length, 1);
  assert.equal(count("open"), 1);
  await button(phone ? "退出全屏" : "返回设备").click();
  await closed(1);
  await enter.click();
  await picture.waitFor();
  assert.equal(count("open"), 2);
  host.revoke();
  await closed(2);
  assert.equal(await enter.count(), 0);
  if (phone) await page.getByText(/请在被控电脑上开启桌面控制/).waitFor();
  const ids = calls
    .filter(({ method }) => method === "remote_screen_close")
    .map(({ args }) => args.id);
  assert.equal(new Set(ids).size, 2);
  const inputs = calls.filter(({ method }) => method === "remote_screen_input");
  for (const { args } of inputs) {
    assert.equal(args.id, ids[0]);
    const afterDrag = phone && ["scroll", "key", "text"].includes(args.action.kind);
    assert.equal(args.revision, afterDrag ? "during-drag" : "next");
  }
  return actions.map(({ kind }) => kind);
}

export async function verifyRemoteWindowWeb({ output, phoneConfig, desktopConfig }) {
  const mobile = await serve(process.env.LUMO_MOBILE_DIST || "apps/mobile/dist");
  const desktop = await serve(join(output, "frontend"));
  const checks = [];
  const engines = process.env.LUMO_QA_PLAYWRIGHT
    ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
    : { webkit };
  const browsers = (
    process.env.LUMO_REMOTE_WINDOW_WEB_BROWSERS || "Chrome,WebKit,Desktop Chrome"
  ).split(",");
  try {
    for (const kind of browsers) {
      const phone = kind !== "Desktop Chrome";
      const browser = await (kind === "WebKit"
        ? engines.webkit.launch()
        : chromium.launch({ channel: "chrome" }));
      let host;
      try {
        const page = await browser.newPage(
          phone
            ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }
            : { viewport: { width: 1280, height: 800 } },
        );
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        const capture = (name) =>
          page.screenshot({ path: join(output, kind + "-" + name + ".png") });
        const images = await page.evaluate(() =>
          ["#274361", "#30624b"].map((color, i) => {
            const canvas = document.createElement("canvas");
            canvas.width = 960;
            canvas.height = 540;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 960, 540);
            ctx.fillStyle = "white";
            ctx.font = "32px sans-serif";
            ctx.fillText("Lumo QA · simulated desktop " + (i + 1), 40, 60);
            ctx.fillRect(286, 306, 80, 46);
            return canvas.toDataURL("image/jpeg", 0.75);
          }),
        );
        host = await screenHost(phone ? phoneConfig : desktopConfig, images);
        try {
          if (phone) {
            await page.addInitScript((link) => {
              localStorage.setItem("lumo.telemetry", "false");
              localStorage.setItem("lumo.pairing", link);
            }, host.link);
            await page.goto(mobile.origin);
          } else {
            await page.goto(desktop.origin + "/?controller=1");
            await page.waitForFunction(() => typeof window.__qaPair === "function");
            await page.evaluate((link) => window.__qaPair(link), host.link);
          }
          const actions = await verifyScreen(page, host, phone, capture);
          assert.deepEqual(errors, []);
          checks.push({ browser: kind, actions, passive: true, exits: true, revocation: true });
          console.log("PASS remote desktop", JSON.stringify(checks.at(-1)));
        } catch (error) {
          await capture("failure").catch(() => {});
          console.error(
            kind,
            errors,
            host.calls.map(({ method }) => method),
            host.actions,
          );
          throw error;
        }
      } finally {
        host?.close();
        await browser.close();
      }
    }
    return checks;
  } finally {
    await mobile.close();
    await desktop.close();
  }
}
