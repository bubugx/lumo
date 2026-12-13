import { build } from "./lib/build-frontend.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { createApp } from "../apps/server/src/app.ts";
import WebSocket from "ws";
import { pairingLink, encode64, encryptPacket, decryptPacket } from "@lumo/protocol";
import assert from "node:assert/strict";
const root = await mkdtemp(join(tmpdir(), "lumo-android-pairing-"));
const app = await createApp({ database: join(root, "relay.sqlite"), logger: false });
await app.listen({ host: "127.0.0.1", port: 0 });
const origin = `http://127.0.0.1:${app.server.address().port}`;
let desktop, first, restored;
try {
  await build({
    entryPoints: [resolve("apps/mobile/connection.ts")],
    outfile: join(root, "connection.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "android-native-boundaries",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(react-native|expo-crypto|expo-secure-store|@react-native-async-storage\/async-storage)$/,
            },
            (args) => ({ path: args.path, namespace: "native" }),
          );
          b.onLoad({ filter: /.*/, namespace: "native" }, (args) => ({
            contents:
              args.path === "react-native"
                ? `export const Platform={OS:'android'};`
                : args.path === "expo-crypto"
                  ? `export {randomUUID} from 'node:crypto';import {randomBytes} from 'node:crypto';export const getRandomBytes=n=>new Uint8Array(randomBytes(n));`
                  : args.path === "expo-secure-store"
                    ? `const storage=globalThis.__secureStore ||= new Map();export const getItemAsync=async k=>storage.get(k);export const setItemAsync=async(k,v)=>{storage.set(k,v)};export const deleteItemAsync=async k=>{storage.delete(k)};`
                    : `export default {};`,
            loader: "js",
          }));
        },
      },
    ],
  });
  globalThis.WebSocket = WebSocket;
  const { Connection } = await import(pathToFileURL(join(root, "connection.mjs")));
  const pair = (await app.inject({ method: "POST", url: "/v1/pairings" })).json(),
    key = encode64(randomBytes(32));
  desktop = new WebSocket(origin.replace("http", "ws") + "/v1/relay");
  await new Promise((done, reject) => {
    desktop.once("open", done);
    desktop.once("error", reject);
  });
  desktop.on("message", (raw) => {
    const data = JSON.parse(raw);
    if (data.type !== "packet") return;
    const message = decryptPacket(key, pair.room, data.payload);
    if (message.type === "hello")
      desktop.send(
        JSON.stringify({
          type: "packet",
          payload: encryptPacket(key, pair.room, { type: "consent", allowed: true }, (n) =>
            randomBytes(n),
          ),
        }),
      );
  });
  desktop.send(
    JSON.stringify({ type: "auth", role: "desktop", room: pair.room, token: pair.desktopToken }),
  );
  const wait = async (predicate) => {
    const end = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() > end) throw Error("state timeout");
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  first = new Connection();
  await first.connect(pairingLink(origin, pair.room, pair.mobileToken, key));
  await wait(() => first.state.status === "connected");
  assert.ok(globalThis.__secureStore.get("lumo.pairing"));
  first.setActive(false);
  await wait(() => first.state.status === "offline");
  restored = new Connection();
  await restored.restore();
  await wait(() => restored.state.status === "connected");
  assert.equal(restored.state.pairing.room, pair.room);
  console.log(
    "PASS Android Connection stores pairing in SecureStore and a fresh instance automatically restores",
  );
  const socket = restored.socket;
  socket.terminate();
  await wait(() => restored.socket !== socket && restored.state.status === "connected");
  restored.setActive(false);
  await wait(() => restored.state.status === "offline");
  restored.setActive(true);
  await wait(() => restored.state.status === "connected");
  console.log(
    "PASS Android connection retries a dropped transport and reconnects after background/foreground",
  );
  await restored.forget();
  assert.equal(globalThis.__secureStore.has("lumo.pairing"), false);
  const clean = new Connection();
  await clean.restore();
  assert.equal(clean.state.pairing, undefined);
  console.log("PASS explicit unpair clears Android credentials and prevents future restore");
} finally {
  first?.setActive(false);
  restored?.setActive(false);
  desktop?.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
}
