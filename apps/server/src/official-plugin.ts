import { verifyPluginArchive } from "./plugin-package.ts";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import semver from "semver";
import { database } from "./database.ts";

// Operator-only initialization, never exposed as an HTTP upload endpoint.
async function limitedBody(response, limit) {
  if (!response.ok)
    throw new Error(`无法读取 npm 资源（HTTP ${response.status}），请先公开发布该版本`);
  const pieces = [];
  let size = 0;
  for await (const piece of response.body) {
    size += piece.length;
    if (size > limit) throw new Error("npm 资源超过大小限制");
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

export async function publishOfficialPlugin({
  dbPath,
  packageName,
  version,
  adminAccount,
  fetcher = fetch,
}) {
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(packageName || "") || !semver.valid(version))
    throw new Error("需要有效的 npm 包名及版本");
  const response = await fetcher(
    `https://registry.npmjs.org/${encodeURIComponent(packageName)}/${version}`,
    { redirect: "error", signal: AbortSignal.timeout(15000) },
  );
  const meta = JSON.parse((await limitedBody(response, 256 * 1024)).toString("utf8"));
  if (meta.name !== packageName || meta.version !== version)
    throw new Error("npm 元数据的包名或版本不一致");
  const url = new URL(meta.dist?.tarball || "https://invalid.invalid");
  if (
    url.origin !== "https://registry.npmjs.org" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("官方插件安装包必须来自 npm 官方仓库");
  const tarball = url.href;
  const bytes = await limitedBody(
    await fetcher(tarball, { redirect: "error", signal: AbortSignal.timeout(30000) }),
    12 * 1024 * 1024,
  );
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (meta.dist?.integrity !== integrity) throw new Error("npm 安装包完整性校验失败");
  const { manifest, metadata, iconData } = await verifyPluginArchive(bytes);
  const official = {
    "@lumo-app/knowledge-studio": "lumo.knowledge-studio",
    "@lumo-app/agentplay": "lumo.agentplay",
    "@lumo-app/figma": "lumo.figma",
    "@lumo-app/requirements": "lumo.requirements",
    "@lumo-app/deploy": "lumo.deploy",
    "@lumo-app/office": "lumo.office",
    "@lumo-app/team-console": "lumo.team-console",
    "@lumo-app/workflow-studio": "lumo.workflow-studio",
    "@lumo-app/git-workspace": "lumo.git-workspace",
    "@lumo-app/skydive": "lumo.skydive",
  };
  if (
    !Object.hasOwn(official, packageName) ||
    manifest.id !== official[packageName] ||
    !semver.valid(manifest.version) ||
    metadata?.name !== packageName ||
    metadata.version !== version ||
    manifest.version !== version ||
    !isDeepStrictEqual(meta.lumo, metadata.lumo) ||
    !isDeepStrictEqual(metadata.lumo?.manifest, manifest)
  )
    throw new Error("仅允许发布清单一致且已登记的官方插件包");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const db = database(dbPath);
  try {
    const admin = db
      .prepare("SELECT id FROM users WHERE email=? AND role='admin'")
      .get(adminAccount.toLowerCase());
    if (!admin) throw new Error("请先初始化管理员账户");
    if (metadata.lumo?.publisherId !== admin.id)
      throw new Error("npm 包的 lumo.publisherId 必须等于管理员发布者 ID");
    const existing = db
      .prepare("SELECT integrity,tarball FROM releases WHERE plugin_id=? AND version=?")
      .get(manifest.id, manifest.version);
    if (existing && (existing.integrity !== integrity || existing.tarball !== tarball))
      throw new Error("已发布版本不可覆盖，请增加插件版本");
    const plugin = db
      .prepare("SELECT owner,package_name,official FROM plugins WHERE id=?")
      .get(manifest.id);
    const previousReleases = db
      .prepare("SELECT version,tarball FROM releases WHERE plugin_id=?")
      .all(manifest.id);
    const legacyRename =
      plugin?.official === 1 &&
      plugin.package_name === "@lumo/knowledge-studio" &&
      previousReleases.every(
        (release) => new URL(release.tarball as string).origin !== "https://registry.npmjs.org",
      );
    if (
      plugin &&
      (plugin.owner !== admin.id || (plugin.package_name !== metadata.name && !legacyRename))
    )
      throw new Error("插件 ID 已被其他账户使用");
    db.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      db.prepare(
        "INSERT INTO plugins(id,package_name,owner,official,status,created,updated) VALUES(?,?,?,1,'published',?,?) ON CONFLICT(id) DO UPDATE SET package_name=excluded.package_name,official=1,status='published',updated=excluded.updated",
      ).run(manifest.id, metadata.name, admin.id, now, now);
      db.prepare(
        "INSERT INTO releases(plugin_id,version,manifest,tarball,integrity,status,notes,created,review_notes,reviewed_at) VALUES(?,?,?,?,?,'published',?,?,'npm 官方插件',?) ON CONFLICT(plugin_id,version) DO NOTHING",
      ).run(
        manifest.id,
        manifest.version,
        JSON.stringify(manifest),
        tarball,
        integrity,
        `${manifest.name} npm 发布`,
        now,
        now,
      );
      db.prepare("UPDATE releases SET icon_data=? WHERE plugin_id=? AND version=?").run(
        iconData,
        manifest.id,
        manifest.version,
      );
      // Retire legacy server-hosted releases after a verified npm release exists.
      for (const release of db
        .prepare("SELECT version,tarball FROM releases WHERE plugin_id=?")
        .all(manifest.id)) {
        if (new URL(release.tarball as string).origin !== "https://registry.npmjs.org") {
          db.prepare(
            "UPDATE releases SET status='withdrawn',review_notes='已迁移到 npm 分发',reviewed_at=? WHERE plugin_id=? AND version=?",
          ).run(now, manifest.id, release.version);
        }
      }
      if (!existing)
        db.prepare("INSERT INTO audit(actor,action,target,created) VALUES(?,?,?,?)").run(
          admin.id,
          "official_plugin_published",
          `${manifest.id}@${manifest.version}`,
          now,
        );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return {
      id: manifest.id,
      version: manifest.version,
      tarball,
      integrity,
      sha256,
      bytes: bytes.length,
    };
  } finally {
    db.close();
  }
}
