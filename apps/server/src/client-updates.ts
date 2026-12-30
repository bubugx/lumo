import semver from "semver";
import { randomUUID } from "node:crypto";

export const updateTargets = [
  "darwin-aarch64",
  "darwin-x86_64",
  "windows-x86_64",
  "windows-aarch64",
  "linux-x86_64",
  "linux-aarch64",
];
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
function artifactURL(value, production) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw fail("更新包地址无效");
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && local && !production))
  )
    throw fail("更新包需要 HTTPS 地址；本地开发仅允许回环 HTTP");
  return url.href;
}
export function validateClientRelease(body, production = true) {
  if (!body || Object.keys(body).some((key) => !["version", "notes", "artifacts"].includes(key)))
    throw fail("版本配置包含未知字段");
  if (
    typeof body.version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-beta)?$/.test(body.version) ||
    !semver.valid(body.version)
  )
    throw fail("请输入正式版或 Beta 版本号，例如 0.1.1 或 0.1.1-beta");
  if (typeof body.notes !== "string" || !body.notes.trim() || body.notes.length > 12000)
    throw fail("请填写更新说明，最多 12000 字");
  if (
    !Array.isArray(body.artifacts) ||
    !body.artifacts.length ||
    body.artifacts.length > updateTargets.length
  )
    throw fail("至少添加一个平台的签名更新包");
  const seen = new Set();
  const artifacts = body.artifacts.map((item) => {
    if (
      !item ||
      Object.keys(item).some((key) => !["target", "url", "signature"].includes(key)) ||
      !updateTargets.includes(item.target) ||
      seen.has(item.target)
    )
      throw fail("更新平台不支持或重复");
    seen.add(item.target);
    if (typeof item.url !== "string" || item.url.length > 2048) throw fail("更新包地址过长");
    if (
      typeof item.signature !== "string" ||
      item.signature.length > 4096 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(item.signature.trim())
    )
      throw fail("请填写 Tauri 生成的 .sig 文件内容");
    const signature = item.signature.trim();
    const decoded = Buffer.from(signature, "base64").toString("utf8");
    const lines = decoded.trim().split(/\r?\n/);
    if (
      lines.length !== 4 ||
      !lines[0].startsWith("untrusted comment:") ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(lines[1]) ||
      Buffer.from(lines[1], "base64").length !== 74 ||
      !lines[2].startsWith("trusted comment:") ||
      Buffer.from(lines[3], "base64").length !== 64
    )
      throw fail("更新包签名格式无效");
    // The client verifies this authenticated comment against the compiled public key.
    if (
      !new RegExp(`(?:^|\\s)version:${body.version.replaceAll(".", "\\.")}($|\\s)`).test(lines[2])
    )
      throw fail("签名必须绑定相同版本，请使用 tauri build 或 signer sign --app-version 生成");
    const url = artifactURL(item.url, production);
    if (item.target.startsWith("darwin-") && !new URL(url).pathname.endsWith(".app.tar.gz"))
      throw fail("macOS 自动更新需要 .app.tar.gz，不能使用 ZIP 或 DMG");
    if (item.target.startsWith("windows-") && !/\.(exe|msi)$/.test(new URL(url).pathname))
      throw fail("Windows 自动更新需要 EXE 或 MSI 安装包");
    if (item.target.startsWith("linux-") && !/\.(AppImage|deb|rpm)$/.test(new URL(url).pathname))
      throw fail("Linux 自动更新需要 AppImage、DEB 或 RPM");
    return { target: item.target, url, signature };
  });
  return { version: body.version, notes: body.notes.trim(), artifacts };
}

// The deployment worker embeds this transaction step so older API images can use it.
export function setClientReleaseStatus(db, release, status, audit) {
  const { id, version } = release;
  const published = status === "published";
  const beta = version.endsWith("-beta");
  if (
    published &&
    beta &&
    db
      .prepare("SELECT 1 FROM client_releases WHERE version=? AND published IS NOT NULL")
      .get(version.slice(0, -5))
  )
    throw Object.assign(new Error("对应的正式版已经发布"), { statusCode: 409 });
  if (status !== release.status) {
    db.prepare(
      "UPDATE client_releases SET status=?,published=COALESCE(published,?) WHERE id=?",
    ).run(status, published ? Date.now() : null, id);
    audit(`client_release_${status}`, version);
  }
  if (published && !beta) {
    const betaVersion = version + "-beta";
    const retired = db
      .prepare(
        "UPDATE client_releases SET status='withdrawn' WHERE version=? AND status='published'",
      )
      .run(betaVersion);
    if (retired.changes) audit("client_release_withdrawn", betaVersion);
  }
}

export function registerClientUpdates(app, { db, user, mutation, audit, production }) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS client_releases(id TEXT PRIMARY KEY, version TEXT UNIQUE NOT NULL, notes TEXT NOT NULL, artifacts TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created INTEGER NOT NULL, published INTEGER);`,
  );
  const unpack = (row) => ({ ...row, artifacts: JSON.parse(row.artifacts) });
  app.get("/v1/admin/client-releases", async (request) => {
    user(request, true);
    return {
      releases: db
        .prepare("SELECT * FROM client_releases ORDER BY created DESC LIMIT 100")
        .all()
        .map(unpack),
    };
  });
  app.post("/v1/admin/client-releases", async (request) => {
    mutation(request);
    const actor = user(request, true);
    const release = validateClientRelease(request.body, production);
    if (db.prepare("SELECT 1 FROM client_releases WHERE version=?").get(release.version))
      throw fail("该版本已存在，不能覆盖已登记的版本", 409);
    const id = randomUUID();
    db.prepare(
      "INSERT INTO client_releases(id,version,notes,artifacts,created) VALUES(?,?,?,?,?)",
    ).run(id, release.version, release.notes, JSON.stringify(release.artifacts), Date.now());
    audit(actor, "client_release_created", release.version);
    return { release: unpack(db.prepare("SELECT * FROM client_releases WHERE id=?").get(id)) };
  });
  app.post(
    "/v1/admin/client-releases/:id/status",
    {
      schema: {
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: { status: { enum: ["published", "withdrawn"] } },
        },
      },
    },
    async (request) => {
      mutation(request);
      const actor = user(request, true);
      db.exec("BEGIN IMMEDIATE");
      try {
        const release = db
          .prepare("SELECT * FROM client_releases WHERE id=?")
          .get(request.params.id);
        if (!release) throw fail("版本不存在", 404);
        setClientReleaseStatus(db, release, request.body.status, (action, version) =>
          audit(actor, action, version),
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return { ok: true };
    },
  );
  // This endpoint receives only OS, CPU architecture, current version and update channel.
  // No installation identifier, conversation or user data is stored.
  app.get(
    "/v1/client-updates/:os/:arch/:version",
    {
      schema: {
        querystring: { type: "object", properties: { channel: { enum: ["stable", "beta"] } } },
      },
    },
    async (request, reply) => {
      const { os, arch, version } = request.params;
      const target = `${os}-${arch}`;
      if (!updateTargets.includes(target) || !semver.valid(version) || version.length > 80)
        throw fail("客户端版本或平台无效");
      const includeBeta = request.query.channel === "beta";
      const release = db
        .prepare("SELECT * FROM client_releases WHERE status='published'")
        .all()
        .map(unpack)
        .filter(
          (release) =>
            (includeBeta || !semver.prerelease(release.version)) &&
            semver.gt(release.version, version) &&
            release.artifacts.some((artifact) => artifact.target === target),
        )
        .sort((a, b) => semver.rcompare(a.version, b.version))[0];
      if (!release) return reply.code(204).send();
      const artifact = release.artifacts.find((item) => item.target === target);
      return {
        version: release.version,
        notes: release.notes,
        pub_date: new Date(release.published).toISOString(),
        url: artifact.url,
        signature: artifact.signature,
      };
    },
  );
}
