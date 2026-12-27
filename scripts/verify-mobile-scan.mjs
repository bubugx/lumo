import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import QRCode from "qrcode";
import WebSocket from "ws";
import { pairingLink, encode64, encryptPacket, decryptPacket } from "@lumo/protocol";

// Production web scanner, actual video frames and QR decoder, live encrypted relay.
// Only the camera hardware is replaced with a canvas-backed MediaStream.
let origin = process.env.LUMO_PUBLIC_ORIGIN || "http://127.0.0.1:4545";
let relay, temp;
if (process.env.LUMO_LOCAL_RELAY === "1") {
  const { createApp } = await import("../apps/server/src/app.ts");
  temp = await mkdtemp(join(tmpdir(), "lumo-scan-"));
  relay = await createApp({ database: join(temp, "relay.sqlite") });
  await relay.listen({ host: "127.0.0.1", port: 0 });
  origin = `http://127.0.0.1:${relay.server.address().port}`;
}
const root = resolve("apps/mobile/dist");
const server = createServer(async (req, res) => {
  try {
    const path = resolve(root, "." + new URL(req.url, "http://localhost").pathname);
    if (!path.startsWith(root + "/") && path !== root) throw new Error("path");
    const body = await readFile(
      path === root + "/" || path === root ? resolve(root, "index.html") : path,
    );
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".html": "text/html", ".ttf": "font/ttf", ".css": "text/css" }[
        extname(path)
      ] || (path === root ? "text/html" : "application/octet-stream"),
    );
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const address = process.env.LUMO_MOBILE_URL || `http://127.0.0.1:${server.address().port}`;
const headers = { origin, "x-lumo-client": "web" };
let browser, desktop, pairing, secondDesktop, secondPairing;
const waitMessage = (socket, predicate) =>
  new Promise((done, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", receive);
      reject(new Error("Relay timeout: " + predicate.toString()));
    }, 60000);
    function receive(data) {
      const message = JSON.parse(data.toString());
      if (predicate(message)) {
        clearTimeout(timer);
        socket.off("message", receive);
        done(message);
      }
    }
    socket.on("message", receive);
  });
try {
  pairing = await (await fetch(origin + "/v1/pairings", { method: "POST", headers })).json();
  assert.ok(pairing.room);
  desktop = new WebSocket(origin.replace(/^http/, "ws") + "/v1/relay");
  await new Promise((done, reject) => {
    desktop.once("open", done);
    desktop.once("error", reject);
  });
  const ready = waitMessage(desktop, (message) => message.type === "ready");
  desktop.send(
    JSON.stringify({
      type: "auth",
      room: pairing.room,
      role: "desktop",
      token: pairing.desktopToken,
    }),
  );
  await ready;
  const key = encode64(randomBytes(32));
  const qr = await QRCode.toDataURL(pairingLink(origin, pairing.room, pairing.mobileToken, key), {
    width: 720,
    margin: 4,
  });
  browser = await chromium.launch({
    headless: true,
    channel: process.env.LUMO_BROWSER_CHANNEL || "chrome",
  });
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
  });
  await context.addInitScript((qr) => {
    localStorage.setItem("lumo.telemetry", "false");
    window.cameraStops = 0;
    window.cameraQr = qr;
    window.scanReady = false;
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 720;
      const image = new Image();
      image.src = window.cameraQr;
      await image.decode();
      const draw = () => {
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 720, 720);
        if (window.scanReady) ctx.drawImage(image, 0, 0, 720, 720);
      };
      draw();
      const stream = canvas.captureStream(5);
      const timer = setInterval(draw, 100);
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => {
          clearInterval(timer);
          window.cameraStops++;
          stop();
        };
      }
      return stream;
    };
  }, qr);
  const page = await context.newPage();
  await page.goto(address);
  await page.getByRole("button", { name: "连接电脑", exact: true }).click();
  assert.equal(await page.locator("input,textarea").count(), 0, "No manual pairing input");
  const hello = waitMessage(
    desktop,
    (message) =>
      message.type === "packet" &&
      decryptPacket(key, pairing.room, message.payload).type === "hello",
  );
  await page.getByText("扫码连接", { exact: true }).click();
  await page.getByLabel("二维码定位框", { exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      Math.abs(document.querySelector('[aria-label="二维码定位框"]').getBoundingClientRect().top) <
      2,
  );
  const frame = await page.getByLabel("二维码定位框", { exact: true }).boundingBox();
  assert.ok(frame.height > 600);
  await mkdir("work/deploy/screenshots", { recursive: true });
  await page.screenshot({ path: "work/deploy/screenshots/mobile-scanner-guide.png" });
  await page.evaluate(() => {
    window.scanReady = true;
  });
  await hello;
  await page.getByText("等待电脑响应", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => window.cameraStops > 0), "Camera stopped after decoding");
  const send = (value) =>
    desktop.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(key, pairing.room, value, (n) => randomBytes(n)),
      }),
    );
  send({ type: "consent", allowed: true });
  send({
    type: "snapshot",
    result: {
      device: { id: "scan-first", name: "Office Mac" },
      sessions: [],
      agents: [{ id: "scanner-test", name: "扫码测试 Agent" }],
      workspaces: [],
      updated: Date.now(),
    },
  });
  await page.getByText("电脑已连接", { exact: true }).waitFor();
  console.log(
    "PASS: real QR video decoded, automatic relay connection, desktop approval and camera cleanup",
  );
  await page.getByRole("button", { name: "更多操作：Office Mac", exact: true }).click();
  await page.getByRole("button", { name: "管理设备", exact: true }).click();
  await page.getByRole("textbox", { name: "设备名称", exact: true }).fill("工作电脑");
  await page.getByRole("button", { name: "保存名称", exact: true }).click();
  await page.getByRole("button", { name: "切换设备：工作电脑", exact: true }).waitFor();
  secondPairing = await (await fetch(origin + "/v1/pairings", { method: "POST", headers })).json();
  assert.ok(secondPairing.room, "Second pairing creation must succeed");
  const secondKey = encode64(randomBytes(32));
  secondDesktop = new WebSocket(origin.replace(/^http/, "ws") + "/v1/relay");
  await new Promise((done, reject) => {
    secondDesktop.once("open", done);
    secondDesktop.once("error", reject);
  });
  const secondReady = waitMessage(secondDesktop, (m) => m.type === "ready");
  secondDesktop.send(
    JSON.stringify({
      type: "auth",
      role: "desktop",
      room: secondPairing.room,
      token: secondPairing.desktopToken,
    }),
  );
  await secondReady;
  console.log("PASS: second desktop relay authenticated");
  const secondHello = waitMessage(
    secondDesktop,
    (m) =>
      m.type === "packet" &&
      decryptPacket(secondKey, secondPairing.room, m.payload).type === "hello",
  );
  secondHello.catch(() => {});
  const secondQr = await QRCode.toDataURL(
    pairingLink(origin, secondPairing.room, secondPairing.mobileToken, secondKey),
    { width: 720, margin: 4 },
  );
  await page.evaluate((qr) => {
    window.cameraQr = qr;
  }, secondQr);
  await page.getByRole("button", { name: "添加设备", exact: true }).click();
  await secondHello;
  const secondSend = (value) =>
    secondDesktop.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(secondKey, secondPairing.room, value, (n) => randomBytes(n)),
      }),
    );
  secondSend({ type: "consent", allowed: true });
  secondSend({
    type: "snapshot",
    result: {
      device: { id: "scan-second", name: "Home Windows" },
      sessions: [],
      agents: [],
      workspaces: [],
      updated: Date.now(),
    },
  });
  await page.getByRole("button", { name: "切换设备：Home Windows", exact: true }).waitFor();
  await page.getByRole("button", { name: "切换设备：工作电脑", exact: true }).click();
  await page.getByText("电脑已连接", { exact: true }).waitFor();
  await page.screenshot({ path: "work/deploy/screenshots/mobile-multi-device.png" });
  await page.getByRole("button", { name: "更多操作：Home Windows", exact: true }).click();
  await page.getByRole("button", { name: "管理设备", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "移除设备", exact: true }).click();
  await page
    .getByRole("button", { name: "切换设备：Home Windows", exact: true })
    .waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "切换设备：工作电脑", exact: true }).waitFor();
  console.log(
    "PASS: scanner positioning guide, two scanned computers, desktop names, rename, switch and remove in mobile UI",
  );
  await context.close();
  const denied = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 390, height: 844 },
  });
  await denied.addInitScript(() => {
    localStorage.setItem("lumo.telemetry", "false");
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  const deniedPage = await denied.newPage();
  await deniedPage.goto(address);
  await deniedPage.getByRole("button", { name: "连接电脑", exact: true }).click();
  await deniedPage.getByText("扫码连接", { exact: true }).click();
  await deniedPage
    .getByText("相机权限未开启，请在浏览器设置中允许相机访问后重试。", { exact: true })
    .waitFor();
  await deniedPage.getByRole("button", { name: "取消扫描" }).click();
  await deniedPage.getByText("连接一台电脑", { exact: true }).waitFor();
  console.log("PASS: camera permission denial and cancellation");
} finally {
  await browser?.close();
  desktop?.close();
  secondDesktop?.close();
  if (pairing?.room)
    await fetch(origin + "/v1/pairings/" + pairing.room, {
      method: "DELETE",
      headers: { ...headers, authorization: `Bearer ${pairing.desktopToken}` },
    });
  if (secondPairing?.room)
    await fetch(origin + "/v1/pairings/" + secondPairing.room, {
      method: "DELETE",
      headers: { ...headers, authorization: `Bearer ${secondPairing.desktopToken}` },
    });
  server.close();
  await relay?.close();
  if (temp) await rm(temp, { recursive: true, force: true });
}
