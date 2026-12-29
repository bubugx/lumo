import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import WebSocket from "ws";
import {
  pairingLink,
  encryptPacket,
  decryptPacket,
  assistedScreenPermissionCapability,
} from "@lumo/protocol";
import { allowsCollaboration, positionedScrollCapability } from "@lumo/protocol/remote-types";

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
const secureInputMessage = "Mac 正在接收安全输入，远程桌面已暂停";
const lockedMessage = "电脑已锁定或不在当前登录桌面";
const chat = {
  id: "screen-entry-chat",
  name: "验收会话",
  agentId: "qa",
  status: "completed",
  updated: Date.now(),
  messages: [],
};

async function screenHost(config, images, collaboration = false, name = "测试电脑", scroller) {
  const { server, room, desktopToken, mobileToken, key } = config;
  assert.equal(new URL(server).hostname, "127.0.0.1");
  let socket;
  const send = (value) =>
    socket.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(key, room, value, randomBytes),
      }),
    );
  const calls = [];
  const actions = [];
  const chatMessages = [];
  let frame;
  let refreshDuringDrag = false;
  let corruptFrame = false;
  let holdFrame = 0;
  let scrollDelay = 0;
  let scrollRevision = 0;
  let paintedScroll = 0;
  const primary = { id: "main", primary: true };
  const secondary = { id: "external", primary: false };
  let displays = [primary, secondary];
  let sentDisplays;
  const displayFrame = (id) =>
    id === secondary.id
      ? { displayId: id, displays, width: 540, height: 960, image: images[2] }
      : { displayId: primary.id, displays, width: 960, height: 540, image: images[0] };
  let screenError;
  let refreshedAfterProtection = false;
  let scope = collaboration ? "collaboration" : "screen";
  const assisted = {
    channel: "assisted:41fb9734-478b-4006-ac64-7070d2e843a7",
    name: "协助配对电脑 B",
    fingerprint: "QA-FINGERPRINT",
    revokePending: false,
    desktopAuthorized: false,
  };
  const screenPermissionChanges = [];
  const snapshot = {
    sessions: collaboration ? [chat] : [],
    workspaces: [],
    agents: collaboration ? [{ id: "qa", name: "验收执行器" }] : [],
    device: collaboration ? { id: "collaboration-fixture", name: "协作电脑" } : { id: name, name },
    capabilities: collaboration
      ? []
      : ["approval_only_v1", "remote_screen_v1", positionedScrollCapability],
    updated: Date.now(),
  };
  async function respond({ method, args }) {
    if (method === "snapshot") return snapshot;
    if (method === "session_index")
      return { items: snapshot.sessions, total: snapshot.sessions.length, version: "fixture" };
    if (method === "send_message") {
      assert(allowsCollaboration(scope));
      chatMessages.push(args);
      return { ok: true };
    }
    if (method === "desktop_ping") return { ok: true };
    if (collaboration && method === "pairing_invitation_status")
      return { state: "none", requests: [] };
    if (collaboration && method === "pairing_assisted_list") return [assisted];
    if (collaboration && method === "pairing_assisted_screen_set") {
      assert.equal(args.channel, assisted.channel);
      assert.equal(typeof args.enabled, "boolean");
      assisted.desktopAuthorized = args.enabled;
      screenPermissionChanges.push(args.enabled);
      return [assisted];
    }
    if (!method.startsWith("remote_")) return null;
    calls.push({ method, args });
    if (method === "remote_screen_open") {
      paintedScroll = scrollRevision;
      frame = { id: randomUUID(), revision: "first", width: 960, height: 540, image: images[0] };
      if (scroller) {
        sentDisplays = displays;
        frame = { ...frame, ...displayFrame(args.displayId) };
      }
      return frame;
    }
    if (method === "remote_screen_close") {
      frame = undefined;
      return { ok: true };
    }
    if (method === "remote_screen_frame") {
      if (scroller && (args.displayId || sentDisplays !== displays)) {
        const id = args.displayId ?? frame.displayId;
        sentDisplays = displays;
        frame = {
          ...frame,
          ...displayFrame(displays.find((display) => display.id === id)?.id),
          revision: "display-" + randomUUID(),
        };
        return frame;
      }
      if (refreshedAfterProtection) {
        refreshedAfterProtection = false;
        frame = { ...frame, revision: "after-secure-input", image: images[1] };
        return frame;
      }
      if (corruptFrame) {
        corruptFrame = false;
        frame = { ...frame, revision: "invalid", image: "data:image/jpeg;base64,AA==" };
        return frame;
      }
      if (refreshDuringDrag) {
        refreshDuringDrag = false;
        frame = { ...frame, revision: "during-drag", image: images[0] };
        return frame;
      }
      if (paintedScroll !== scrollRevision) {
        paintedScroll = scrollRevision;
        frame = { ...frame, revision: `scroll-${paintedScroll}`, image: images[paintedScroll % 2] };
        return frame;
      }
      if (frame?.revision !== "first") return null;
      frame = { ...frame, revision: "next", image: images[1] };
      return frame;
    }
    if (method === "remote_screen_input") {
      actions.push(args.action);
      if (args.action.kind === "scroll") {
        await scroller?.scroll(args.action);
        scrollRevision++;
      }
      return { ok: true };
    }
    return null;
  }
  async function receive(data) {
    const packet = JSON.parse(data.toString());
    if (packet.type !== "packet") return;
    const message = decryptPacket(key, room, packet.payload);
    if (message.type === "hello") {
      send({ type: "consent", allowed: true, scope });
      send({ type: "snapshot", result: snapshot });
    }
    if (message.type === "request") {
      if (
        screenError &&
        ["remote_screen_open", "remote_screen_frame", "remote_screen_input"].includes(
          message.method,
        )
      ) {
        calls.push({ method: message.method, args: message.args });
        send({ type: "response", id: message.id, error: screenError });
        return;
      }
      const result = await respond(message);
      const reply = () => send({ type: "response", id: message.id, result });
      let delay = message.args?.action?.kind === "scroll" ? scrollDelay : 0;
      if (message.method === "remote_screen_frame" && holdFrame) {
        delay = holdFrame;
        holdFrame = 0;
      }
      if (delay) {
        const origin = socket;
        setTimeout(() => {
          if (origin === socket && origin.readyState === WebSocket.OPEN) reply();
        }, delay);
      } else reply();
    }
  }
  async function connect() {
    socket = new WebSocket(server.replace(/^http/, "ws") + "/v1/relay");
    await once(socket, "open");
    socket.send(JSON.stringify({ type: "auth", role: "desktop", room, token: desktopToken }));
    const [ready] = await once(socket, "message");
    assert.equal(JSON.parse(ready.toString()).type, "ready");
    socket.on("message", (data) => {
      void receive(data).catch((error) => {
        console.error("Simulated desktop request failed", error);
        socket.close();
      });
    });
  }
  await connect();
  return {
    link: pairingLink(server, room, mobileToken, key),
    calls,
    actions,
    chatMessages,
    screenPermissionChanges,
    setScreenError(error) {
      refreshedAfterProtection = !error && screenError === secureInputMessage;
      screenError = error;
    },
    scroller,
    currentRevision: () => frame?.revision,
    unplugDisplay() {
      displays = [primary];
    },
    delayScroll(milliseconds) {
      scrollDelay = milliseconds;
    },
    slowFrame(milliseconds) {
      holdFrame = milliseconds;
    },
    refresh() {
      refreshDuringDrag = true;
    },
    corrupt() {
      corruptFrame = true;
    },
    setPhoneScreen(enabled) {
      scope = enabled ? "collaboration_screen" : "collaboration";
      snapshot.capabilities = enabled
        ? [
            "remote_screen_v1",
            positionedScrollCapability,
            "pairing-delegation",
            assistedScreenPermissionCapability,
          ]
        : [];
      send({ type: "consent", allowed: true, scope });
      send({ type: "snapshot", result: snapshot });
    },
    setCollaboration(enabled) {
      scope = enabled ? "collaboration_screen" : "screen";
      snapshot.sessions = enabled ? [chat] : [];
      snapshot.capabilities = enabled
        ? ["remote_screen_v1", positionedScrollCapability, "workbench_conversations_v1"]
        : ["approval_only_v1", "remote_screen_v1", positionedScrollCapability];
      snapshot.updated = Date.now();
      send({ type: "consent", allowed: true, scope });
      send({ type: "snapshot", result: snapshot });
    },
    revoke() {
      snapshot.capabilities = snapshot.capabilities.filter(
        (capability) => capability === "approval_only_v1",
      );
      snapshot.updated = Date.now();
      send({ type: "snapshot", result: snapshot });
    },
    async pause() {
      const closed = once(socket, "close");
      socket.close();
      await closed;
      frame = undefined;
    },
    resume: connect,
    close: () => socket.close(),
  };
}

async function verifyAssistedScreenSwitch(page, collaboration, capture) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.getByRole("tab", { name: "设备", exact: true }).click();
  assert.equal(await button("让另一台电脑连接这台电脑").count(), 0);
  collaboration.setPhoneScreen(true);
  await button("让另一台电脑连接这台电脑").click();
  const toggle = page.getByRole("switch", { name: "允许「协助配对电脑 B」控屏" });
  await toggle.waitFor();
  await until(async () => !(await toggle.isChecked()), "assisted screen should default to off");
  await toggle.click();
  await button("允许控屏").waitFor();
  assert.deepEqual(collaboration.screenPermissionChanges, []);
  await capture("assisted-screen-confirm");
  await button("允许控屏").click();
  await until(() => toggle.isChecked(), "the confirmed permission was not reflected");
  await capture("assisted-screen-on");
  await toggle.click();
  await until(
    async () => !(await toggle.isChecked()),
    "turning off screen access did not update the switch",
  );
  assert.deepEqual(collaboration.screenPermissionChanges, [true, false]);
  await capture("assisted-screen-off");
  collaboration.setPhoneScreen(false);
  await button("让另一台电脑连接这台电脑").waitFor({ state: "detached" });
  await page.getByRole("tab", { name: "会话", exact: true }).click();
  await page.getByRole("heading", { name: chat.name, exact: true }).waitFor();
}

async function desktopScroller(browser) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.setContent(`
    <body style="margin:0">
      <main style="width:750px;height:100vh;overflow:auto">
        <div style="height:4800px"></div>
      </main>
    </body>
  `);
  const pane = page.locator("main");
  const offset = () => pane.evaluate((element) => element.scrollTop);
  await pane.evaluate((element) => {
    element.scrollTop = 1200;
  });
  return {
    offset,
    async scroll({ x, y, delta }) {
      const before = await offset();
      await page.mouse.move(x * 960, y * 540);
      await page.mouse.wheel(0, -40 * delta);
      await until(
        async () => Math.sign((await offset()) - before) === -Math.sign(delta),
        "the scroll event did not move the target desktop page",
      );
    },
  };
}
async function verifyPhonePinch(page, picture, actions, capture) {
  const before = await picture.boundingBox();
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  const count = actions.length;
  // Touchscreen dispatch exercises the browser's real pointer capture and
  // touch-action handling. Leave one finger moving after the first lifts.
  const session = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints });
  const a = { id: 1, x: x - 40, y };
  const b = { id: 2, x: x + 40, y };
  try {
    await page.touchscreen.tap(x, y);
    await touch("touchStart", a);
    await touch("touchStart", a, b);
    await touch("touchMove", { ...a, x: x - 80 }, { ...b, x: x + 80 });
    await until(async () => {
      const box = await picture.boundingBox();
      return box && box.width > before.width * 1.95;
    }, "a two-finger spread did not zoom the remote desktop");
    await touch("touchMove", { ...a, x: x - 114 }, { ...b, x: x + 46 });
    await until(async () => {
      const box = await picture.boundingBox();
      return box && box.x < x - before.width - 25;
    }, "two fingers did not pan the enlarged desktop");
    await capture("pinch");
    await touch("touchEnd", { ...a, x: x - 114 });
    await touch("touchMove", { ...a, x: x - 114, y: y + 55 });
    await touch("touchEnd");
    await wait(400);
    assert.equal(actions.length, count, "a pinch sent remote mouse or scroll input");
    assert.equal(await page.evaluate(() => window.visualViewport.scale), 1);
    // The next single tap must target the pixels under the finger at the new scale.
    const enlarged = await picture.boundingBox();
    await page.touchscreen.tap(x, y);
    await until(() => actions.length === count + 1, "a fresh tap after a pinch was lost");
    const click = actions.at(-1);
    assert.equal(click.kind, "click");
    assert(Math.abs(click.x - (x - enlarged.x) / enlarged.width) < 0.01);
    assert(Math.abs(click.y - (y - enlarged.y) / enlarged.height) < 0.01);
    await touch("touchStart", { ...a, x: x - 90 }, { ...b, x: x + 90 });
    await touch("touchMove", a, b);
    await touch("touchEnd");
    await until(async () => {
      const box = await picture.boundingBox();
      return box && Math.abs(box.width - before.width) < 1;
    }, "pinching in did not restore the fitted frame");
    await wait(380);
    assert.equal(actions.length, count + 1, "pinch-in produced remote input");
  } finally {
    await session.detach();
  }
}

async function verifyScreen(page, host, phone, capture) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const choice = button("控制桌面：测试电脑");
  const deviceMenu = button("更多操作：测试电脑");
  const deviceEntry = phone
    ? page.getByRole("dialog", { name: "设备操作", exact: true }).getByRole("button", {
        name: "控制电脑桌面",
        exact: true,
      })
    : page.getByRole("menuitem", { name: "控制电脑桌面", exact: true });
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const conversation = page.getByRole("heading", { name: chat.name, exact: true });
  const activeDevice = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("lumo.devices.v1")).activeDeviceId);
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
  if (phone) {
    await conversation.waitFor();
    await tab("设备").click();
    await button("切换设备：协作电脑").waitFor();
  }
  await deviceMenu.waitFor();
  assert.equal(await button("控制电脑桌面").count(), 0);
  assert.equal(await deviceEntry.count(), 0);
  if (phone) {
    assert.equal(await activeDevice(), "test-workspace");
    await page.setViewportSize({ width: 320, height: 740 });
    await button("更多操作：协作电脑").click();
    await button("管理设备").waitFor();
    assert.equal(await deviceEntry.count(), 0);
    await page.keyboard.press("Escape");
    await button("管理设备").waitFor({ state: "hidden" });
    const trigger = await deviceMenu.boundingBox();
    assert(trigger && trigger.width >= 44);
    await deviceMenu.click();
    await until(async () => {
      const action = await deviceEntry.boundingBox();
      return (
        action &&
        action.height >= 44 &&
        action.y >= trigger.y + trigger.height &&
        action.x + action.width <= 320
      );
    }, "device menu did not fit below its trigger in the narrow viewport");
    await page.setViewportSize({ width: 375, height: 812 });
    await capture("device-entry");
  } else {
    await deviceMenu.click();
    await deviceEntry.waitFor();
    await capture("device-entry");
  }
  assert.equal(await page.getByText(/查看远程审批|全屏查看审批窗口|待处理审批/).count(), 0);
  await wait(500);
  assert.equal(calls.length, 0, "pairing alone must not start a desktop session");
  await deviceEntry.click();
  await picture.waitFor();
  await until(() => count("frame") >= 2, "viewer did not poll the next desktop frame");
  for (const enabled of [true, false]) {
    const before = count("frame");
    host.setCollaboration(enabled);
    await until(() => count("frame") > before, "switching collaboration stopped frame polling");
    assert.equal(count("open"), 1, "switching collaboration reopened the desktop");
    assert.equal(count("close"), 0, "switching collaboration closed the desktop");
  }
  await wait(1300);
  const idleStart = count("frame");
  await wait(2000);
  const idlePolls = count("frame") - idleStart;
  assert(idlePolls >= 1 && idlePolls <= 4, `static desktop polled ${idlePolls} times in 2s`);
  const original = await picture.boundingBox();
  assert(original && Math.abs(original.width / original.height - 16 / 9) < 0.03);
  await capture("fit");
  const openTool = async (label) => {
    await button("展开远程工具").click();
    await button(label).click();
  };
  const enlarged = async () => (await picture.boundingBox())?.width > original.width;
  if (phone) {
    assert.doesNotMatch(await button("横屏").innerText(), /横屏/);
    await button("横屏").click();
    await button("竖屏").waitFor();
    assert.doesNotMatch(await button("竖屏").innerText(), /竖屏/);
    await until(
      async () => (await picture.boundingBox()).height > (await picture.boundingBox()).width,
      "landscape command did not rotate the in-page viewer",
    );
    await page.setViewportSize({ width: 812, height: 375 });
    await until(
      async () => (await picture.boundingBox()).width > (await picture.boundingBox()).height,
      "viewer did not adapt to physical landscape",
    );
    await capture("landscape");
    await page.setViewportSize({ width: 375, height: 812 });
    await button("竖屏").click();
    await button("横屏").waitFor();
    const collapsed = await button("展开远程工具").boundingBox();
    await button("展开远程工具").click();
    await button("适应屏幕").waitFor({ state: "hidden" });
    await button("键盘").waitFor();
    const center = await button("收起远程工具").boundingBox();
    assert.deepEqual(center, collapsed, "expanding keeps the hub at the center");
    const sectors = await Promise.all(
      ["放大", "拖动", "移动鼠标", "键盘"].map((label) => button(label).boundingBox()),
    );
    const offsets = sectors.map(({ x, y, width, height }) => ({
      x: x + width / 2 - (center.x + center.width / 2),
      y: y + height / 2 - (center.y + center.height / 2),
    }));
    const radii = offsets.map(({ x, y }) => Math.hypot(x, y));
    assert(Math.max(...radii) - Math.min(...radii) < 2, "tools share a circular radius");
    assert(offsets.some(({ x }) => x < -40) && offsets.some(({ x }) => x > 40));
    assert(offsets.some(({ y }) => y < -40) && offsets.some(({ y }) => y > 40));
    const inner = await page.getByTestId("remote-wheel-center").boundingBox();
    assert(
      inner &&
        Math.abs(inner.x + inner.width / 2 - center.x - center.width / 2) < 1 &&
        Math.abs(inner.y + inner.height / 2 - center.y - center.height / 2) < 1,
      "the wheel center must be concentric with the close button",
    );
    await until(
      () =>
        button("键盘").evaluate(
          (element) => +getComputedStyle(element.parentElement.parentElement).opacity > 0.99,
        ),
      "tool wheel did not finish expanding",
    );
    await capture("wheel");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await button("收起远程工具").click();
    await button("键盘").waitFor({ state: "detached" });
    await button("展开远程工具").click();
    await button("键盘").waitFor();
    assert.deepEqual(await button("收起远程工具").boundingBox(), center);
    const angle = Math.PI / 8;
    await page.touchscreen.tap(
      center.x + center.width / 2 + 103 * Math.sin(angle),
      center.y + center.height / 2 - 103 * Math.cos(angle),
    );
  } else await button("放大").click();
  await until(enlarged, "desktop image did not resize");
  if (phone) {
    await button("键盘").waitFor({ state: "detached" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openTool("适应屏幕");
  } else await button("适应屏幕").click();
  await until(
    async () => Math.abs((await picture.boundingBox())?.width - original.width) < 1,
    "desktop did not fit the screen",
  );

  const box = await picture.boundingBox();
  const x = box.x + box.width * 0.34;
  const y = box.y + box.height * 0.61;
  const field = page.getByLabel("发送到电脑的文字", { exact: true });
  const ready = () =>
    until(
      async () =>
        (await field.isEditable()) &&
        (!phone || !(await page.getByText("操作中…", { exact: true }).count())),
      "input receipt not applied",
    );
  const observe = async (kind) =>
    until(() => actions.some((action) => action.kind === kind), "missing " + kind);
  host.slowFrame(phone ? 4900 : 8300);
  await page.getByText("等待画面更新", { exact: true }).waitFor();
  assert.equal(await picture.count(), 1);
  assert.equal(await picture.isVisible(), true);
  if (phone) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  assert.equal(actions.length, 0, "stale screen must not receive input");
  await page.getByText("等待画面更新", { exact: true }).waitFor({ state: "hidden" });
  assert.equal(count("open"), 1, "a slow or timed-out frame must not reopen the desktop");
  if (phone) {
    await page.touchscreen.tap(x, y);
    await observe("click");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await wait(520);
    await page.mouse.up();
    await observe("right");
    await page.mouse.dblclick(x, y);
    await observe("double");
    await openTool("移动鼠标");
    await page.touchscreen.tap(x, y);
    await observe("move");
    await openTool("拖动");
    await page.mouse.move(x, y);
    await page.mouse.down();
    host.refresh();
    await until(
      () =>
        calls.some(
          ({ method, args }) => method === "remote_screen_frame" && args.revision === "during-drag",
        ),
      "the phone did not receive the updated desktop during the drag",
    );
    await page.mouse.move(x + 40, y + 25);
    await page.mouse.up();
    await observe("drag");
    await page.getByText("轻点单击 · 上下滑动滚动", { exact: true }).waitFor();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 105);
    await page.mouse.up();
    await observe("scroll");
    await openTool("键盘");
    await ready();
    assert(
      await field.evaluate((element) => element === document.activeElement),
      "opening the keyboard should focus the editor",
    );
    assert.equal(await field.getAttribute("enterkeyhint"), "send");
    assert.equal(await button("发送文字").count(), 0);
    await button("关闭键盘").waitFor();
    assert(
      await field.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.outlineStyle === "none" && style.boxShadow === "none";
      }),
      "the focused input should have no browser outline or shadow",
    );
    const firstKey = await button("回车").boundingBox();
    const lastKey = await button("撤销").boundingBox();
    assert(
      Math.abs(firstKey.y - lastKey.y) < 1 && lastKey.x > 375,
      "shortcuts must stay on a single horizontal strip",
    );
    await capture("keyboard");
    // Emulate a short visual viewport without changing the layout viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, "height", { configurable: true, value: 335 });
      Object.defineProperty(viewport, "offsetTop", { configurable: true, value: 14 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await until(async () => {
      const desktop = await picture.boundingBox();
      const editor = await field.boundingBox();
      const key = await button("回车").boundingBox();
      return (
        desktop &&
        desktop.height > 60 &&
        desktop.y >= 14 &&
        desktop.y + desktop.height <= editor.y &&
        editor.y + editor.height < key.y &&
        key.y + key.height <= 349
      );
    }, "keyboard obscured the frame or shortcut strip");
    await wait(220);
    const resized = await picture.boundingBox();
    assert(
      resized.width > resized.height && resized.width < box.width,
      "the portrait keyboard rotated or clipped the screen",
    );
    await field.fill("Lumo 桌面测试 42");
    await capture("keyboard-resized", { x: 0, y: 14, width: 375, height: 335 });
    await field.fill("");
    await button("撤销").scrollIntoViewIfNeeded();
    await until(
      async () => (await button("撤销").boundingBox()).x < 340,
      "shortcuts did not scroll",
    );
    await button("回车").scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      delete viewport.height;
      delete viewport.offsetTop;
      viewport.dispatchEvent(new Event("resize"));
    });
    await until(async () => (await field.boundingBox()).y > 500, "viewport did not recover");
    await button("回车").click();
    assert(
      await field.evaluate((element) => element === document.activeElement),
      "the shortcut stole input focus",
    );
  } else {
    await page.mouse.click(x, y);
    await observe("click");
    await ready();
    await page.mouse.click(x, y, { button: "right" });
    await observe("right");
    await ready();
    await page.mouse.dblclick(x, y);
    await observe("double");
    await ready();
    await page.mouse.move(x + 1, y);
    await observe("move");
    await ready();
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 25);
    await page.mouse.up();
    await observe("drag");
    await ready();
    await wait(50);
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 120);
    await observe("scroll");
    await ready();
    await button("常用按键").click();
    await page.getByRole("menuitem", { name: "回车", exact: true }).click();
  }
  for (const kind of ["click", "right", "double", "move", "drag"]) {
    const action = actions.find((item) => item.kind === kind);
    assert(
      Math.abs(action.x - 0.34) < 0.014 && Math.abs(action.y - 0.61) < 0.014,
      kind + " coordinates",
    );
  }
  const drag = actions.find((item) => item.kind === "drag");
  assert(Math.abs((drag.toX - drag.x) * box.width - 40) < 2);
  assert(Math.abs((drag.toY - drag.y) * box.height - 25) < 2);
  await observe("key");
  await ready();
  if (phone) await field.press("Enter"); // An empty draft sends nothing.
  await field.fill("Lumo 桌面测试 42");
  if (phone) {
    await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    assert.equal(await field.inputValue(), "Lumo 桌面测试 42", "IME confirmation sent the draft");
    await field.press("Enter");
  } else await button("发送文字").click();
  await observe("text");
  if (phone) {
    await until(async () => (await field.inputValue()) === "", "sending did not clear the draft");
    assert(
      await field.evaluate((element) => element === document.activeElement),
      "sending should keep the editor focused",
    );
  }
  assert.deepEqual(
    actions
      .filter((item) => ["key", "text", "scroll"].includes(item.kind))
      .map((item) => (item.kind === "scroll" ? { kind: item.kind, delta: item.delta } : item)),
    [
      { kind: "scroll", delta: -3 },
      { kind: "key", key: "Enter" },
      { kind: "text", text: "Lumo 桌面测试 42" },
    ],
  );
  const scrolls = () => actions.filter(({ kind }) => kind === "scroll");
  const firstScroll = scrolls()[0];
  assert(Math.abs(firstScroll.x - 0.34) < 0.014 && Math.abs(firstScroll.y - 0.61) < 0.014);
  await ready();
  if (phone) {
    await button("关闭键盘").click();
    await until(async () => {
      const restored = await picture.boundingBox();
      return (
        restored && Math.abs(restored.y - box.y) < 1 && Math.abs(restored.height - box.height) < 1
      );
    }, "desktop did not return to its pre-keyboard geometry");
  }
  const scrollBox = await picture.boundingBox();
  const scrollX = scrollBox.x + scrollBox.width * 0.34;
  const scrollY = scrollBox.y + scrollBox.height * 0.61;
  const burst = async (direction) => {
    const before = scrolls().length;
    const offset = await host.scroller.offset();
    if (phone) {
      const start = scrollY - (direction > 0 ? 108 : 0);
      const touch =
        page.context().browser()?.browserType().name() === "chromium"
          ? await page.context().newCDPSession(page)
          : undefined;
      if (touch)
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: scrollX, y: start }],
        });
      else {
        await page.mouse.move(scrollX, start);
        await page.mouse.down();
      }
      try {
        for (const distance of [36, 72, 106]) {
          const to = start + direction * distance;
          if (touch)
            await touch.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x: scrollX, y: to }],
            });
          else await page.mouse.move(scrollX, to);
        }
        await until(() => scrolls().length > before, "a swipe must scroll before the finger lifts");
      } finally {
        if (touch) {
          await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await touch.detach();
        } else await page.mouse.up();
      }
    } else {
      await page.mouse.move(scrollX, scrollY);
      await page.mouse.wheel(0, -direction * 40);
      await until(() => scrolls().length > before, "the first wheel step was not sent");
      await picture.evaluate(
        (element, { x, y, direction }) => {
          for (let i = 0; i < 36; i++)
            element.dispatchEvent(
              new WheelEvent("wheel", {
                bubbles: true,
                cancelable: true,
                clientX: x,
                clientY: y,
                deltaY: -direction * 10,
              }),
            );
        },
        { x: scrollX, y: scrollY, direction },
      );
    }
    await until(
      () =>
        scrolls()
          .slice(before)
          .reduce((sum, { delta }) => sum + delta * direction, 0) >= (phone ? 3 : 10),
      "continuous scroll did not deliver the wheel or swipe distance under delayed acknowledgements",
    );
    const batches = scrolls().slice(before);
    assert(
      batches.length >= 2 && batches.length <= (phone ? 3 : 4),
      "scroll should deliver a bounded number of batches",
    );
    assert(
      batches.every(
        ({ delta, x: targetX, y: targetY }) =>
          Math.sign(delta) === direction &&
          Math.abs(delta) <= 10 &&
          Math.abs(targetX - 0.34) < 0.014 &&
          Math.abs(targetY - (0.61 - (phone && direction > 0 ? 108 / scrollBox.height : 0))) < 0.02,
      ),
      `scroll must stay at its starting point: ${JSON.stringify(batches)}`,
    );
    await until(
      () =>
        calls.some(
          ({ method, args }) =>
            method === "remote_screen_frame" && args.revision === `scroll-${scrolls().length}`,
        ),
      "the controller did not receive the frame changed by scrolling",
    );
    await until(
      async () => Math.sign((await host.scroller.offset()) - offset) === -direction,
      "the desktop page should scroll in both directions",
    );
    const finalBox = await picture.boundingBox();
    for (const key of ["x", "y", "width", "height"])
      assert(Math.abs(finalBox[key] - scrollBox[key]) < 1, "scroll moved or zoomed the viewer");
    await wait(300);
  };
  host.delayScroll(220);
  await burst(-1);
  await burst(1);
  host.delayScroll(0);
  assert.equal(actions.filter((item) => item.kind === "click").length, 1);
  assert.equal(count("open"), 1);
  // A trackpad/browser pinch uses a control-modified wheel event and must
  // be consumed locally without scrolling or zooming while on the desktop.
  const scrollCount = scrolls().length;
  const surface = phone ? page.getByTestId("remote-desktop-surface") : picture;
  assert(
    await surface.evaluate(
      (element, { x, y }) => {
        const event = new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 140,
          clientX: x,
          clientY: y,
        });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      },
      { x: scrollX, y: scrollY },
    ),
  );
  assert.equal(scrolls().length, scrollCount);
  if (phone) {
    if (page.context().browser()?.browserType().name() === "webkit") {
      // Playwright cannot inject a mouse wheel into a mobile WebKit context.
      // The desktop page still receives a real wheel through desktopScroller.
      await surface.evaluate(
        (element, { x, y }) =>
          element.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              deltaY: 120,
              clientX: x,
              clientY: y,
            }),
          ),
        { x: scrollX, y: scrollY },
      );
    } else {
      await page.mouse.move(scrollX, scrollY);
      await page.mouse.wheel(0, 120);
    }
    await until(
      () => scrolls().length > scrollCount,
      "the mobile web viewer did not route wheel input",
    );
  }

  if (phone && page.context().browser()?.browserType().name() === "chromium")
    await verifyPhonePinch(page, picture, actions, capture);

  const monitor = button("切换显示器");
  await monitor.click();
  const external = page.getByRole(phone ? "button" : "menuitem", { name: "显示器 2", exact: true });
  await external.waitFor();
  await capture("monitor-picker");
  await external.click();
  await until(async () => {
    const box = await picture.boundingBox();
    return (
      box &&
      box.height > box.width &&
      (await monitor.isEnabled()) &&
      (phone || (await picture.getAttribute("tabindex")) === "0")
    );
  }, "the portrait display did not become the active viewer");
  assert.equal(count("open"), 1, "switching displays must reuse the current viewer");
  const secondaryFrame = host.currentRevision();
  assert(secondaryFrame.startsWith("display-"));
  const secondaryBox = await picture.boundingBox();
  if (phone)
    await page.touchscreen.tap(
      secondaryBox.x + secondaryBox.width / 2,
      secondaryBox.y + secondaryBox.height / 2,
    );
  else
    await page.mouse.click(
      secondaryBox.x + secondaryBox.width / 2,
      secondaryBox.y + secondaryBox.height / 2,
    );
  await until(
    () =>
      calls.some(
        ({ method, args }) =>
          method === "remote_screen_input" &&
          args.revision === secondaryFrame &&
          args.action.kind === "click",
      ),
    "input was not bound to the newly selected display",
  );
  host.unplugDisplay();
  await monitor.waitFor({ state: "detached" });
  await until(async () => {
    const box = await picture.boundingBox();
    return box && box.width > box.height;
  }, "unplugging the active display did not restore the primary display");
  await button(phone ? "退出全屏" : "结束控屏").click();
  await closed(1);
  if (!phone) await button("断开本次连接").waitFor();
  const openDesktopChoices = async () => {
    await button("更多").click();
    await button("控制电脑桌面").click();
  };
  if (phone) {
    assert.equal(await activeDevice(), "test-workspace");
    await page.setViewportSize({ width: 375, height: 812 });
    await tab("会话").click();
    await conversation.waitFor();
    await openDesktopChoices();
    assert.equal(await button("控制桌面：协作电脑").count(), 0);
    await choice.waitFor();
    await capture("conversation-entry");
    assert.equal(count("open"), 1);
    await choice.click();
  } else {
    await deviceMenu.click();
    await deviceEntry.click();
  }
  await picture.waitFor();
  assert.equal(count("open"), 2);
  if (phone) {
    await button("退出全屏").click();
    await closed(2);
    await conversation.waitFor();
    assert.equal(await activeDevice(), "test-workspace");
    await openDesktopChoices();
    await choice.click();
    await picture.waitFor();
    assert.equal(count("open"), 3);
  }
  const beforeReconnect = count("open");
  const actionCount = actions.length;
  await host.pause();
  await page.getByText("连接恢复中", { exact: true }).waitFor();
  assert.equal(await picture.isVisible(), true);
  const offlineBox = await picture.boundingBox();
  const offlineX = offlineBox.x + offlineBox.width / 2;
  const offlineY = offlineBox.y + offlineBox.height / 2;
  await page.mouse.move(offlineX, offlineY);
  if (phone) {
    await page.mouse.down();
    await page.mouse.move(offlineX, offlineY - 68, { steps: 2 });
    await page.mouse.up();
  } else await page.mouse.wheel(0, 120);
  await capture("reconnecting");
  await host.resume();
  await until(() => count("open") === beforeReconnect + 1, "viewer did not reopen after reconnect");
  await page.getByText("连接恢复中", { exact: true }).waitFor({ state: "hidden" });
  await picture.waitFor();
  assert.equal(actions.length, actionCount, "input while disconnected must not be replayed");
  if (phone) assert.equal(await activeDevice(), "test-workspace");
  host.corrupt();
  await page.getByText("无法显示电脑桌面画面，请重新打开", { exact: true }).waitFor();
  await closed(beforeReconnect);
  await button(phone ? "重新打开画面" : "查看画面").click();
  await picture.waitFor();
  assert.equal(count("open"), beforeReconnect + 2);
  host.revoke();
  await closed(beforeReconnect + 1);
  if (phone) {
    await conversation.waitFor();
    await tab("设备").click();
    await deviceMenu.click();
    await button("管理设备").waitFor();
    assert.equal(await deviceEntry.count(), 0);
    await page.keyboard.press("Escape");
    await button("管理设备").waitFor({ state: "hidden" });
    await button("切换设备：测试电脑").click();
    await tab("任务").click();
    await page.getByTestId("remote-access-unavailable").waitFor();
    await tab("会话").click();
    await button("切换会话").waitFor();
    const unavailable = page.getByTestId("remote-access-unavailable");
    const title = unavailable.getByRole("heading", {
      name: "当前电脑的远程协作未开启",
      exact: true,
    });
    await title.waitFor();
    const area = await unavailable.boundingBox();
    const top = await title.boundingBox();
    const bottom = await unavailable.getByRole("button", { name: "连接管理" }).boundingBox();
    assert(area && top && bottom);
    assert(Math.abs((top.y + bottom.y + bottom.height) / 2 - (area.y + area.height / 2)) < 3);
    assert(Math.abs(bottom.x + bottom.width / 2 - (area.x + area.width / 2)) < 2);
    await capture("remote-access-unavailable");
    await tab("设备").click();
  } else {
    await deviceMenu.click();
    await page.getByRole("menuitem", { name: "重命名", exact: true }).waitFor();
    assert.equal(await deviceEntry.count(), 0);
    await page.keyboard.press("Escape");
  }
  const ids = calls
    .filter(({ method }) => method === "remote_screen_close")
    .map(({ args }) => args.id);
  assert.equal(new Set(ids).size, beforeReconnect + 1);
  const inputs = calls.filter(({ method }) => method === "remote_screen_input");
  for (const { args } of inputs) {
    assert.equal(args.id, ids[0]);
    if (phone && args.action.kind === "drag") assert.equal(args.revision, "next");
    else assert(/^(next|during-drag|scroll-\d+|display-.+)$/.test(args.revision));
  }
  return {
    actions: actions.map(({ kind }) => kind),
    idlePolls,
    actualScrollOffset: true,
    displaySwitch: true,
  };
}

async function verifySecureInputIsolation({
  page,
  browser,
  host,
  phone,
  desktop,
  images,
  server,
  capture,
  errors,
}) {
  const count = (target, action) =>
    target.calls.filter(({ method }) => method === "remote_screen_" + action).length;
  const picture = page.locator(phone ? '[aria-label="远程电脑桌面"]' : 'img[alt="远程电脑桌面"]');
  if (phone) await page.getByRole("tab", { name: "设备", exact: true }).click();
  await page.getByRole("button", { name: "更多操作：测试电脑", exact: true }).click();
  await page
    .getByRole(phone ? "button" : "menuitem", { name: "控制电脑桌面", exact: true })
    .click();
  await picture.waitFor();

  const response = await fetch(`${server}/v1/pairings`, { method: "POST" });
  assert(response.ok);
  const otherHost = await screenHost(
    { ...(await response.json()), server, key: randomBytes(32).toString("base64") },
    images,
    false,
    "第二台电脑",
  );
  const other = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  other.on("pageerror", (error) => errors.push(String(error)));
  const otherPicture = other.getByAltText("远程电脑桌面", { exact: true });
  try {
    const frameCount = host.calls.length;
    await other.goto(desktop.origin + "/?controller=1");
    await other.waitForFunction(() => typeof window.__qaPair === "function");
    await other.evaluate((link) => window.__qaPair(link), otherHost.link);
    await other.getByRole("button", { name: "更多操作：第二台电脑", exact: true }).waitFor();
    await until(
      () => host.calls.length > frameCount,
      "first desktop stopped polling after second controller connected",
    );
    assert.equal(count(otherHost, "open"), 0, "establishing a connection starts no screen capture");
    assert.equal(await picture.isVisible(), true);
    assert.equal(count(host, "open"), 1);

    await other.getByRole("button", { name: "更多操作：第二台电脑", exact: true }).click();
    await other.getByRole("menuitem", { name: "控制电脑桌面", exact: true }).click();
    await otherPicture.waitFor();
    const protection = page.getByText("安全输入保护中", { exact: true });
    host.setScreenError(secureInputMessage);
    await protection.waitFor();
    await picture.waitFor({ state: "detached" });
    const placeholder = page.getByText("被控 Mac 结束安全输入后，桌面会自动恢复。", {
      exact: true,
    });
    if (phone) await placeholder.tap();
    else await placeholder.click();
    await page.keyboard.press("Enter");
    await capture("secure-input");
    assert.equal(await otherPicture.isVisible(), true);
    await otherPicture.click();
    await until(
      () => otherHost.actions.some(({ kind }) => kind === "click"),
      "input on the other computer was blocked by the first computer's prompt",
    );
    assert.equal(count(host, "input"), 0);
    assert.equal(count(otherHost, "open"), 1);
    host.setScreenError(undefined);
    await picture.waitFor();
    assert.equal(count(host, "open"), 1, "secure input must not reopen or replace a live session");
    if (phone) {
      const box = await picture.boundingBox();
      assert(box);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    } else await picture.click();
    await until(
      () => host.actions.some(({ kind }) => kind === "click"),
      "input did not resume after the protected prompt",
    );
    const input = host.calls.find(({ method }) => method === "remote_screen_input");
    assert.equal(input.args.revision, "after-secure-input");
    host.setScreenError(secureInputMessage);
    await protection.waitFor();
    await picture.waitFor({ state: "detached" });
    host.setScreenError(lockedMessage);
    await page.getByText(lockedMessage, { exact: true }).waitFor();
    await page.getByText("画面中断", { exact: true }).waitFor();
    assert.equal(await protection.count(), 0);
    assert.equal(await picture.count(), 0);
    await until(() => count(host, "close") === 1, "lock must release the protected viewer");
    assert.equal(count(host, "open"), 1);
    await capture("locked");
    host.setScreenError(undefined);
    await page
      .getByRole("button", { name: phone ? "重新打开画面" : "查看画面", exact: true })
      .click();
    await picture.waitFor();
    assert.equal(count(host, "open"), 2);
    await other.getByRole("button", { name: "返回设备", exact: true }).click();
    await page.getByRole("button", { name: phone ? "退出全屏" : "返回设备", exact: true }).click();
    await until(
      () => count(host, "close") === 2 && count(otherHost, "close") === 1,
      "both desktops should release their own viewer",
    );
    const closed = host.calls.filter(({ method }) => method === "remote_screen_close");
    assert.equal(closed[0].args.id, input.args.id);
    assert.notEqual(closed[1].args.id, input.args.id);
  } finally {
    await other.close();
    otherHost.close();
  }
}

export async function verifyRemoteWindowWeb({
  output,
  phoneConfig,
  desktopConfig,
  secureInputOnly = false,
}) {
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
      let host, collaboration;
      try {
        const page = await browser.newPage(
          phone
            ? {
                locale: "zh-CN",
                viewport: { width: 375, height: 812 },
                isMobile: true,
                hasTouch: true,
              }
            : { locale: "zh-CN", viewport: { width: 1280, height: 800 } },
        );
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        const capture = async (name, clip) => {
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({
            path: join(output, kind + "-" + name + ".png"),
            clip,
            animations: "disabled",
          });
        };
        const images = await page.evaluate(() =>
          ["#274361", "#30624b", "#4c3a5f"].map((color, i) => {
            const canvas = document.createElement("canvas");
            canvas.width = i === 2 ? 540 : 960;
            canvas.height = i === 2 ? 960 : 540;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "white";
            ctx.font = "32px sans-serif";
            ctx.fillText(i === 2 ? "Lumo QA · display 2" : "Lumo QA · main display", 40, 60);
            ctx.fillRect(286, 306, 80, 46);
            return canvas.toDataURL("image/jpeg", 0.75);
          }),
        );
        host = await screenHost(
          phone ? phoneConfig : desktopConfig,
          images,
          false,
          "测试电脑",
          secureInputOnly ? undefined : await desktopScroller(browser),
        );
        try {
          if (phone) {
            const server = phoneConfig.server;
            const response = await fetch(`${server}/v1/pairings`, { method: "POST" });
            assert(response.ok);
            collaboration = await screenHost(
              { ...(await response.json()), server, key: randomBytes(32).toString("base64") },
              images,
              true,
            );
            await page.addInitScript(
              ([screen, workspace]) => {
                localStorage.setItem("lumo.telemetry", "false");
                const devices = [
                  { id: "test-workspace", name: "协作电脑" },
                  { id: "test-desktop", name: "测试电脑" },
                ];
                localStorage.setItem(
                  "lumo.devices.v1",
                  JSON.stringify({ devices, activeDeviceId: devices[0].id }),
                );
                localStorage.setItem("lumo.device.test-workspace", workspace);
                localStorage.setItem("lumo.device.test-desktop", screen);
              },
              [host.link, collaboration.link],
            );
            await page.goto(`${mobile.origin}/#/chat/${chat.id}`);
          } else {
            await page.goto(desktop.origin + "/?controller=1");
            await page.waitForFunction(() => typeof window.__qaPair === "function");
            await page.evaluate((link) => window.__qaPair(link), host.link);
          }
          if (secureInputOnly) {
            await verifySecureInputIsolation({
              page,
              browser,
              host,
              phone,
              desktop,
              images,
              server: phoneConfig.server,
              capture,
              errors,
            });
            assert.deepEqual(errors, []);
            checks.push({
              browser: kind,
              independentConnections: true,
              secureInputRecovery: true,
              terminalErrorRecovery: true,
            });
            console.log("PASS secure-input isolation", JSON.stringify(checks.at(-1)));
            continue;
          }
          if (phone) await verifyAssistedScreenSwitch(page, collaboration, capture);
          const result = await verifyScreen(page, host, phone, capture);
          if (!phone) {
            host.setCollaboration(true);
            await page.evaluate((sessionId) => window.__qaOpenSession(sessionId), chat.id);
            const more = page.getByRole("button", { name: "更多操作", exact: true });
            const enter = page.getByRole("menuitem", { name: "控制电脑桌面", exact: true });
            await more.waitFor();
            assert.equal(
              await page.getByRole("button", { name: "控制电脑桌面", exact: true }).count(),
              0,
            );
            assert.equal(await enter.count(), 0);
            await more.focus();
            await page.keyboard.press("Enter");
            await enter.waitFor();
            await capture("conversation-entry");
            await enter.click();
            const desktop = page.getByRole("region", { name: "远程桌面", exact: true });
            await desktop.getByAltText("远程电脑桌面").waitFor();
            const frames = host.calls.filter(
              ({ method }) => method === "remote_screen_frame",
            ).length;
            host.setCollaboration(false);
            await until(
              () =>
                host.calls.filter(({ method }) => method === "remote_screen_frame").length > frames,
              "session desktop stopped when collaboration was disabled",
            );
            const closes = () =>
              host.calls.filter(({ method }) => method === "remote_screen_close").length;
            const beforeClose = closes();
            const endControl = desktop.getByRole("button", { name: "结束控屏", exact: true });
            await endControl.click();
            await desktop.waitFor({ state: "detached" });
            await until(() => closes() === beforeClose + 1, "ending control did not close sharing");
            const conversation = page.locator(".computer-remote-conversation");
            await conversation.getByRole("status").filter({ hasText: "允许远程协作" }).waitFor();
            host.setCollaboration(true);
            await more.click();
            await page.getByRole("menuitem", { name: /^控制(电脑桌面|桌面 · 测试电脑)$/ }).click();
            await desktop.getByAltText("远程电脑桌面").waitFor();
            await endControl.click();
            await desktop.waitFor({ state: "detached" });
            await until(() => closes() === beforeClose + 2, "reopened sharing did not close");
            const message = "结束控屏后继续远程会话";
            await conversation.getByRole("textbox", { name: /^发给 .+ 的消息$/ }).fill(message);
            await conversation.getByRole("button", { name: "发送任务", exact: true }).click();
            await until(
              () => host.chatMessages.length === 1,
              "the remote chat did not receive the message",
            );
            assert.equal(host.chatMessages[0].sessionId, chat.id);
            assert.equal(host.chatMessages[0].text, message);
          }
          assert.deepEqual(errors, []);
          assert.equal(collaboration?.calls.length ?? 0, 0);
          checks.push({
            browser: kind,
            ...result,
            passive: true,
            exits: true,
            revocation: true,
            collaborationToggle: true,
            ...(!phone && { endingControlPreservesChat: true }),
          });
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
        collaboration?.close();
        await browser.close();
      }
    }
    return checks;
  } finally {
    await mobile.close();
    await desktop.close();
  }
}
