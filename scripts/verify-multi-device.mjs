import { build } from "./lib/build-frontend.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { createApp } from "../apps/server/src/app.ts";
import WebSocket from "ws";
import { pairingLink, encode64, encryptPacket, decryptPacket } from "@lumo/protocol";
import assert from "node:assert/strict";
const temp = await mkdtemp(join(tmpdir(), "lumo-multi-device-"));
const app = await createApp({ database: join(temp, "relay.sqlite"), logger: false });
await app.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${app.server.address().port}`;
const hosts = [];
let manager, restored, migrated;
const wait = async (predicate) => {
  const end = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() > end) throw Error("multi-device state timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};
try {
  await build({
    entryPoints: [resolve("apps/mobile/connection.ts")],
    outfile: join(temp, "connection.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "native-storage-adapters",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(react-native|expo-crypto|expo-secure-store|@react-native-async-storage\/async-storage)$/,
            },
            (a) => ({ path: a.path, namespace: "native" }),
          );
          b.onLoad({ filter: /.*/, namespace: "native" }, (a) => ({
            contents:
              a.path === "react-native"
                ? `export const Platform={OS:'android'};`
                : a.path === "expo-crypto"
                  ? `export {randomUUID} from 'node:crypto';import {randomBytes} from 'node:crypto';export const getRandomBytes=n=>new Uint8Array(randomBytes(n));`
                  : a.path === "expo-secure-store"
                    ? `const s=globalThis.__multiSecrets ||= new Map();export const getItemAsync=async k=>s.get(k)||null;export const setItemAsync=async(k,v)=>{s.set(k,v)};export const deleteItemAsync=async k=>{s.delete(k)};`
                    : `const s=globalThis.__multiMeta ||= new Map();export default {getItem:async k=>s.get(k)||null,setItem:async(k,v)=>{s.set(k,v)},removeItem:async k=>{s.delete(k)}};`,
            loader: "js",
          }));
        },
      },
    ],
  });
  globalThis.WebSocket = WebSocket;
  const { DeviceConnections } = await import(pathToFileURL(join(temp, "connection.mjs")));
  for (const name of ["Office Mac", "Home Windows"]) {
    const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json(),
      key = encode64(randomBytes(32));
    const socket = new WebSocket(origin.replace("http", "ws") + "/v1/relay");
    await new Promise((done, reject) => {
      socket.once("open", done);
      socket.once("error", reject);
    });
    const host = {
      name,
      pair,
      key,
      socket,
      requests: [],
      link: pairingLink(origin, pair.room, pair.mobileToken, key),
    };
    hosts.push(host);
    const send = (value) =>
      socket.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(key, pair.room, value, (n) => randomBytes(n)),
        }),
      );
    socket.on("message", (raw) => {
      const packet = JSON.parse(raw);
      if (packet.type !== "packet") return;
      const request = decryptPacket(key, pair.room, packet.payload);
      if (request.type === "hello") {
        send({ type: "consent", allowed: true });
        send({
          type: "snapshot",
          result: {
            device: { id: name, name },
            sessions: [{ id: "same-session-id", name, mode: "single", messages: [] }],
            agents: [],
            workspaces: [],
            updated: 1,
          },
        });
      }
      if (request.type === "request") {
        host.requests.push(request.method);
        if (request.method === "slow")
          setTimeout(() => send({ type: "response", id: request.id, result: name }), 100);
        else send({ type: "response", id: request.id, result: name });
      }
    });
    socket.send(
      JSON.stringify({ type: "auth", role: "desktop", room: pair.room, token: pair.desktopToken }),
    );
  }
  manager = new DeviceConnections();
  await manager.connect(hosts[0].link);
  await wait(() => manager.state.snapshot.device?.name === hosts[0].name);
  const first = manager.state.activeDeviceId;
  await manager.connect(hosts[1].link);
  await wait(
    () =>
      manager.state.devices.length === 2 &&
      manager.state.devices.every((d) => d.status === "connected"),
  );
  const second = manager.state.activeDeviceId;
  assert.equal(manager.state.devices[0].name, "Office Mac");
  assert.equal(manager.state.devices[1].name, "Home Windows");
  assert.equal(await manager.request("identity"), "Home Windows");
  await manager.switchDevice(first);
  assert.equal(manager.state.snapshot.sessions[0].name, "Office Mac");
  assert.equal(await manager.request("identity"), "Office Mac");
  const pending = manager.request("slow");
  const rejected = assert.rejects(pending, /操作设备已切换/);
  await manager.switchDevice(second);
  await rejected;
  await manager.renameDevice(first, "工作电脑");
  assert.equal(manager.state.devices[0].name, "工作电脑");
  assert.equal(globalThis.__multiSecrets.size, 2);
  assert.ok(!globalThis.__multiMeta.get("lumo.devices.v1").includes("lumo://"));
  manager.setActive(false);
  await wait(() => manager.state.devices.every((d) => d.status === "offline"));
  restored = new DeviceConnections();
  await restored.restore();
  await wait(() => restored.state.devices.every((d) => d.status === "connected"));
  assert.equal(restored.state.activeDeviceId, second);
  assert.equal(restored.state.devices[0].name, "工作电脑");
  await restored.removeDevice(second);
  assert.equal(restored.state.activeDeviceId, first);
  assert.equal(await restored.request("identity"), "Office Mac");
  assert.equal(globalThis.__multiSecrets.size, 1);
  const socketBefore = hosts[0].requests.length;
  await restored.request("identity");
  assert.equal(hosts[0].requests.length, socketBefore + 1);
  restored.setActive(false);
  await wait(() => restored.state.status === "offline");
  restored.setActive(true);
  await wait(() => restored.state.status === "connected");
  assert.equal(restored.state.devices[0].name, "工作电脑");
  await restored.removeDevice(first);
  assert.equal(globalThis.__multiSecrets.size, 0);
  const clean = new DeviceConnections();
  await clean.restore();
  assert.equal(clean.state.devices.length, 0);
  assert.equal(clean.state.pairing, undefined);
  globalThis.__multiMeta.delete("lumo.devices.v1");
  globalThis.__multiSecrets.set("lumo.pairing", hosts[0].link);
  migrated = new DeviceConnections();
  await migrated.restore();
  await wait(() => migrated.state.status === "connected");
  assert.equal(migrated.state.devices.length, 1);
  assert.equal(globalThis.__multiSecrets.has("lumo.pairing"), false);
  await migrated.forget();
  assert.equal(globalThis.__multiSecrets.size, 0);
  const result = {
    passed: true,
    checkedAt: new Date().toISOString(),
    checks: [
      "two simultaneous encrypted computer connections",
      "desktop-generated default names",
      "switch request and snapshot isolation with overlapping session IDs",
      "in-flight response cannot cross devices",
      "rename survives restart and reconnect",
      "active-device selection persists",
      "remove one device preserves the other connection",
      "per-device secure credentials, no tokens in metadata",
      "single-device legacy migration without rescanning",
    ],
  };
  await writeFile("work/deploy/multi-device-result.json", JSON.stringify(result, null, 2));
  console.log("PASS", JSON.stringify(result));
} finally {
  manager?.setActive(false);
  restored?.setActive(false);
  migrated?.setActive(false);
  hosts.forEach((h) => h.socket.close());
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
