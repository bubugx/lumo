import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { validateClientRelease } from "../src/client-updates.ts";
const admin = { email: "updates-admin@test.invalid", password: "Lumo-updates-test-2026" };
const headers = { origin: "http://127.0.0.1:1431", "x-lumo-client": "web" };
// Metadata fixture only; actual cryptographic verification belongs to the native
// updater and is separately tested using real signed Tauri artifacts.
const signature = (version) =>
  Buffer.from(
    `untrusted comment: signature from minisign secret key\n${Buffer.alloc(74, 1).toString("base64")}\ntrusted comment: timestamp:1\tfile:Lumo.app.tar.gz\tversion:${version}\n${Buffer.alloc(64, 2).toString("base64")}\n`,
  ).toString("base64");
const body = (version = "0.1.1", target = "darwin-aarch64") => ({
  version,
  notes: `版本 ${version} 更新说明`,
  artifacts: [
    {
      target,
      url: `https://downloads.example.com/Lumo-${version}.app.tar.gz`,
      signature: signature(version),
    },
  ],
});
test("client updates: admin drafts, explicit publication, platform isolation, semver ordering and withdrawal", async () => {
  const app = await createApp({ database: ":memory:", admin });
  try {
    assert.equal((await app.inject("/v1/client-updates/darwin/aarch64/0.1.0")).statusCode, 204);
    assert.equal((await app.inject("/v1/admin/client-releases")).statusCode, 401);
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers,
      payload: admin,
    });
    assert.equal(login.statusCode, 200, login.body);
    const auth = { ...headers, cookie: `lumo_session=${login.cookies[0].value}` };
    const ids = [];
    for (const version of ["0.1.2", "0.1.10", "0.1.3"]) {
      const draft = await app.inject({
        method: "POST",
        url: "/v1/admin/client-releases",
        headers: auth,
        payload: body(version),
      });
      assert.equal(draft.statusCode, 200, draft.body);
      ids.push(draft.json().release.id);
      assert.equal(
        (await app.inject("/v1/client-updates/darwin/aarch64/0.1.0")).statusCode,
        version === "0.1.2" ? 204 : 200,
      );
      const published = await app.inject({
        method: "POST",
        url: `/v1/admin/client-releases/${ids.at(-1)}/status`,
        headers: auth,
        payload: { status: "published" },
      });
      assert.equal(published.statusCode, 200, published.body);
    }
    const latest = (await app.inject("/v1/client-updates/darwin/aarch64/0.1.0")).json();
    assert.equal(latest.version, "0.1.10");
    assert.equal(latest.signature, signature("0.1.10"));
    assert(latest.pub_date);
    assert(latest.notes);
    for (const path of [
      "/v1/client-updates/darwin/x86_64/0.1.0",
      "/v1/client-updates/windows/x86_64/0.1.0",
      "/v1/client-updates/darwin/aarch64/0.1.10",
      "/v1/client-updates/darwin/aarch64/5.0.0",
    ])
      assert.equal((await app.inject(path)).statusCode, 204);
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/v1/admin/client-releases",
          headers: auth,
          payload: body("0.1.10"),
        })
      ).statusCode,
      409,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/v1/admin/client-releases/${ids[1]}/status`,
          headers: auth,
          payload: { status: "withdrawn" },
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await app.inject("/v1/client-updates/darwin/aarch64/0.1.0")).json().version,
      "0.1.3",
    );
    assert.equal(
      (await app.inject({ url: "/v1/admin/client-releases", headers: auth })).json().releases
        .length,
      3,
    );
    const audit = (await app.inject({ url: "/v1/admin/audit", headers: auth })).json().entries;
    assert(audit.some((a) => a.action === "client_release_published"));
    assert(audit.some((a) => a.action === "client_release_withdrawn"));
  } finally {
    await app.close();
  }
});
test("client updates reject unprivileged and cross-origin mutations, invalid packages, mismatched signed versions and unsafe URLs", async () => {
  const app = await createApp({ database: ":memory:", admin, production: true });
  try {
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/admin/login",
      headers,
      payload: admin,
    });
    const auth = { ...headers, cookie: `lumo_session=${login.cookies[0].value}` };
    const pub = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      headers,
      payload: { email: "updates-publisher@test.invalid", password: "Lumo-publisher-test-2026" },
    });
    for (const [h, code] of [
      [headers, 401],
      [{ ...headers, cookie: `lumo_session=${pub.cookies[0].value}` }, 403],
      [{ ...auth, origin: "https://evil.invalid" }, 403],
      [{ cookie: auth.cookie }, 403],
    ] as [Record<string, string>, number][]) {
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/v1/admin/client-releases",
            headers: h,
            payload: body(),
          })
        ).statusCode,
        code,
      );
    }
    for (const change of [
      (b) => ({ ...b, version: "latest" }),
      (b) => ({ ...b, version: "0.2.0-beta.1" }),
      (b) => ({ ...b, notes: "" }),
      (b) => ({ ...b, artifacts: [] }),
      (b) => ({ ...b, artifacts: [...b.artifacts, ...b.artifacts] }),
      (b) => ({ ...b, conversation: "private" }),
      (b) => ({ ...b, version: "0.1.2" }),
      (b) => ({
        ...b,
        artifacts: [{ ...b.artifacts[0], url: "http://127.0.0.1/Lumo.app.tar.gz" }],
      }),
      (b) => ({
        ...b,
        artifacts: [
          { ...b.artifacts[0], url: "https://user:password@downloads.example.com/Lumo.app.tar.gz" },
        ],
      }),
      (b) => ({
        ...b,
        artifacts: [{ ...b.artifacts[0], url: "https://downloads.example.com/Lumo.zip" }],
      }),
      (b) => ({ ...b, artifacts: [{ ...b.artifacts[0], signature: "fake-signature" }] }),
    ]) {
      const r = await app.inject({
        method: "POST",
        url: "/v1/admin/client-releases",
        headers: auth,
        payload: change(body()),
      });
      assert.equal(r.statusCode, 400, r.body);
    }
    for (const path of [
      "/v1/client-updates/darwin/aarch64/not-a-version",
      "/v1/client-updates/ios/aarch64/0.1.0",
    ])
      assert.equal((await app.inject(path)).statusCode, 400);
    assert.throws(() =>
      validateClientRelease(
        {
          ...body(),
          artifacts: [{ ...body().artifacts[0], url: "http://192.168.1.1/Lumo.app.tar.gz" }],
        },
        false,
      ),
    );
    assert.equal(
      validateClientRelease(
        {
          ...body(),
          artifacts: [{ ...body().artifacts[0], url: "http://127.0.0.1:4546/Lumo.app.tar.gz" }],
        },
        false,
      ).artifacts.length,
      1,
    );
  } finally {
    await app.close();
  }
});

test("client release prerelease versions use the exact -beta suffix", () => {
  assert.throws(() => validateClientRelease(body("0.5.0-rc-beta")), /正式版或 Beta/);
});

test("beta updates require opt-in, respect platform and withdrawal, and advance to the matching stable version", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lumo-beta-updates-"));
  const app = await createApp({ database: ":memory:", admin, downloadDirectory: directory });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const login = await app.inject({
    method: "POST",
    url: "/v1/auth/admin/login",
    headers,
    payload: admin,
  });
  assert.equal(login.statusCode, 200, login.body);
  const auth = { ...headers, cookie: `lumo_session=${login.cookies[0].value}` };
  async function draft(version: string, target?: string) {
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/client-releases",
      headers: auth,
      payload: body(version, target),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().release.id;
  }
  async function setStatus(id: string, status: "published" | "withdrawn" = "published") {
    const response = await app.inject({
      method: "POST",
      url: `/v1/admin/client-releases/${id}/status`,
      headers: auth,
      payload: { status },
    });
    assert.equal(response.statusCode, 200, response.body);
  }
  const check = (version: string, channel = "", arch = "aarch64") =>
    app.inject(`/v1/client-updates/darwin/${arch}/${version}${channel && `?channel=${channel}`}`);
  const beta = "0.5.0-beta";
  const installers = [
    { platform: "mac-arm64", version: beta },
    { platform: "android", version: "0.2.23" },
  ].map((item) => ({
    ...item,
    url: `/downloads/${item.platform}.zip`,
    downloadUrl: `https://github.com/example/lumo/releases/download/v${beta}/${item.platform}.zip`,
  }));
  await writeFile(join(directory, "preview.json"), JSON.stringify({ artifacts: installers }));
  await setStatus(await draft("0.4.2"));
  const preview = await draft(beta);
  assert.equal((await check("0.4.2", "beta")).statusCode, 204);
  assert.deepEqual((await app.inject("/downloads/preview.json")).json().artifacts, []);
  await setStatus(preview);
  assert.deepEqual((await app.inject("/downloads/preview.json")).json().artifacts, installers);
  assert.equal((await check("0.4.1")).json().version, "0.4.2");
  assert.equal((await check("0.4.2", "stable")).statusCode, 204);
  const offered = (await check("0.4.2", "beta")).json();
  assert.equal(offered.version, beta);
  assert.equal(offered.signature, signature(beta));
  assert.equal((await check("0.4.2", "beta", "x86_64")).statusCode, 204);
  assert.equal((await check("0.4.2", "unknown")).statusCode, 400);
  await setStatus(preview, "withdrawn");
  assert.equal((await check("0.4.1", "beta")).json().version, "0.4.2");
  assert.equal((await check(beta, "beta")).statusCode, 204);
  assert.deepEqual((await app.inject("/downloads/preview.json")).json().artifacts, []);
  await setStatus(preview);
  const stable = await draft("0.5.0");
  await setStatus(stable);
  assert.deepEqual((await app.inject("/downloads/preview.json")).json().artifacts, []);
  assert.equal((await check(beta)).json().version, "0.5.0");
  assert.equal((await check(beta, "beta")).json().version, "0.5.0");
  assert.equal((await check("0.5.0", "beta")).statusCode, 204);
  await setStatus(stable, "withdrawn");
  const superseded = await app.inject({
    method: "POST",
    url: `/v1/admin/client-releases/${preview}/status`,
    headers: auth,
    payload: { status: "published" },
  });
  assert.equal(superseded.statusCode, 409, superseded.body);
  assert.equal((await check("0.4.2", "beta")).statusCode, 204);
  assert.deepEqual((await app.inject("/downloads/preview.json")).json().artifacts, []);
  const newer = await draft("0.5.1-beta");
  await setStatus(newer);
  assert.equal((await check("0.4.2", "beta")).json().version, "0.5.1-beta");
});

test("website and Android downloads follow withdrawal and fall back per platform, including pre-history releases", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lumo-downloads-"));
  const installer = (platform: string, version: string, release = version) => {
    const filename = `lumo-${platform}-${version}.${platform === "android" ? "apk" : "zip"}`;
    return {
      platform,
      version,
      url: `/downloads/${filename}`,
      downloadUrl: `https://github.com/example/lumo/releases/download/v${release}/${filename}`,
      bytes: 42,
      sha256: "a".repeat(64),
    };
  };
  const arm = installer("mac-arm64", "0.4.2");
  const android = installer("android", "0.2.22", "0.4.2");
  const oldArm = installer("mac-arm64", "0.4.1");
  const oldAndroid = installer("android", "0.2.21", "0.4.1");
  const intel = installer("mac-x64", "0.4.0");
  const { downloadUrl: _downloadUrl, ...localArtifact } = oldAndroid;
  const localAndroid = { ...localArtifact, releaseVersion: "0.4.1" };
  const writeManifest = (history = []) =>
    writeFile(
      join(directory, "latest.json"),
      JSON.stringify({ artifacts: [arm, android, intel], history }),
    );
  await writeManifest([oldArm, localAndroid]);
  const requests: string[] = [];
  const app = await createApp({
    database: ":memory:",
    admin,
    downloadDirectory: directory,
    fetch: async (url) => {
      requests.push(String(url));
      assert.equal(url, "https://github.com/example/lumo/releases/download/v0.4.1/latest.json");
      return Response.json({ artifacts: [oldArm, oldAndroid, installer("mac-x64", "0.4.1")] });
    },
  });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const login = await app.inject({
    method: "POST",
    url: "/v1/auth/admin/login",
    headers,
    payload: admin,
  });
  assert.equal(login.statusCode, 200, login.body);
  const auth = { ...headers, cookie: `lumo_session=${login.cookies[0].value}` };
  async function draft(version: string) {
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/client-releases",
      headers: auth,
      payload: body(version),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().release.id;
  }
  async function setStatus(id: string, status: "published" | "withdrawn") {
    const response = await app.inject({
      method: "POST",
      url: `/v1/admin/client-releases/${id}/status`,
      headers: auth,
      payload: { status },
    });
    assert.equal(response.statusCode, 200, response.body);
  }
  async function downloads() {
    const response = await app.inject("/downloads/latest.json");
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["cache-control"], "no-store");
    return response.json().artifacts;
  }
  const old = await draft("0.4.1");
  await setStatus(old, "published");
  const latest = await draft("0.4.2");
  assert.deepEqual(await downloads(), [oldArm, localAndroid, intel]);
  await setStatus(latest, "published");
  assert.deepEqual(await downloads(), [arm, android, intel]);

  await setStatus(latest, "withdrawn");
  assert.deepEqual(await downloads(), [oldArm, localAndroid, intel]);
  assert.deepEqual(requests, []);
  const update = await app.inject("/v1/client-updates/darwin/aarch64/0.4.0");
  assert.equal(update.json().version, "0.4.1");
  assert.equal((await app.inject("/v1/client-updates/darwin/aarch64/0.4.1")).statusCode, 204);

  // The previous website publisher discarded installers when overwriting the manifest.
  await writeManifest();
  assert.deepEqual(await downloads(), [intel, oldArm, oldAndroid]);
  assert.equal(requests.length, 1);
  await setStatus(old, "withdrawn");
  assert.deepEqual(await downloads(), [intel]);
  await writeManifest([oldArm, localAndroid]);
  assert.deepEqual(await downloads(), [intel]);
  await setStatus(latest, "published");
  assert.deepEqual(await downloads(), [arm, android, intel]);
});
