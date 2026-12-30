import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { c as tarCreate } from "tar";
import { verifyPluginArchive } from "../src/plugin-package.ts";

async function archive(
  t,
  {
    panel = "<h1>Plugin</h1>",
    id = "test.plugin",
    duplicate = false,
    icon,
    permissions = ["storage"],
    backgroundProcess,
    worker = true,
  }: {
    id?: string;
    panel?: string;
    duplicate?: boolean;
    icon?: string;
    permissions?: string[];
    backgroundProcess?: Record<string, unknown>;
    worker?: boolean;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "lumo-archive-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "package"));
  const manifest = {
    apiVersion: 1,
    id,
    name: "Plugin",
    version: "1.0.0",
    permissions,
    panel: "panel.html",
    ...(icon ? { icon: "icon.svg" } : {}),
    ...(backgroundProcess ? { backgroundProcess } : {}),
  };
  await writeFile(join(dir, "package/lumo.plugin.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "package/panel.html"), panel);
  if (icon) await writeFile(join(dir, "package/icon.svg"), icon);
  if (backgroundProcess && worker)
    await writeFile(join(dir, "package/worker"), "#!/bin/sh\nexit 0\n");
  const chunks = [];
  for await (const chunk of tarCreate(
    { cwd: dir, gzip: true },
    duplicate ? ["package", "package/panel.html"] : ["package"],
  ))
    chunks.push(chunk);
  return { bytes: Buffer.concat(chunks), manifest };
}

test("duplicate tar entries cannot override a validated plugin asset", async (t) => {
  const { bytes, manifest } = await archive(t, { duplicate: true });
  await assert.rejects(verifyPluginArchive(bytes, manifest), /重复条目/);
});

test("market validation rejects assets that the native host cannot load", async (t) => {
  const { bytes, manifest } = await archive(t, {
    panel: "x".repeat(2 * 1024 * 1024 + 1),
  });
  await assert.rejects(verifyPluginArchive(bytes, manifest), /大小限制/);
});

test("shared permission validation rejects unknown capabilities", async (t) => {
  const { bytes, manifest } = await archive(t, {
    permissions: ["shell.unrestricted"],
  });
  await assert.rejects(verifyPluginArchive(bytes, manifest), /不支持的插件权限/);
});

test("background processes must declare a supported target and a regular packaged file", async (t) => {
  const permissions = ["process.background"];
  const valid = await archive(t, {
    permissions,
    backgroundProcess: { "macos-aarch64": "worker" },
  });
  assert.deepEqual(
    (await verifyPluginArchive(valid.bytes, valid.manifest)).manifest,
    valid.manifest,
  );
  for (const options of [
    { permissions },
    { backgroundProcess: { "macos-aarch64": "worker" } },
    { permissions, backgroundProcess: { "macos-aarch64": "../worker" } },
    { permissions, backgroundProcess: { "macos-aarch64": "worker" }, worker: false },
    { permissions, backgroundProcess: { "unknown-target": "worker" } },
  ]) {
    const { bytes } = await archive(t, options);
    await assert.rejects(verifyPluginArchive(bytes), /后台进程/);
  }
});

test("archive manifests must match reviewed metadata semantically", async (t) => {
  const { bytes, manifest } = await archive(t);
  await assert.rejects(
    verifyPluginArchive(bytes, { ...manifest, permissions: [] }),
    /必须完全一致/,
  );
  await verifyPluginArchive(bytes, Object.fromEntries(Object.entries(manifest).reverse()));
});

test("catalog icon bytes come from the verified package, regardless of manifest order", async (t) => {
  const icon =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';
  const { bytes, manifest } = await archive(t, { icon });
  const verified = await verifyPluginArchive(bytes, manifest);
  assert.equal(
    verified.iconData,
    `data:image/svg+xml;base64,${Buffer.from(icon).toString("base64")}`,
  );
  const noIcon = await archive(t);
  assert.equal((await verifyPluginArchive(noIcon.bytes)).iconData, null);
});

test("retired office packages cannot be submitted again", async (t) => {
  const { bytes } = await archive(t, { id: "lumo.office" });
  await assert.rejects(verifyPluginArchive(bytes), /已停止提供/);
});
