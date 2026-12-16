import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { c as tarCreate } from "tar";
import { createApp } from "../src/app.ts";
import { database } from "../src/database.ts";
import { publishOfficialPlugin } from "../src/official-plugin.ts";

for (const [packageName, pluginId, pluginName] of [
  ["@lumo-app/knowledge-studio", "lumo.knowledge-studio", "知识空间"],
  ["@lumo-app/agentplay", "lumo.agentplay", "AgentPlay"],
  ["@lumo-app/figma", "lumo.figma", "设计稿"],
  ["@lumo-app/requirements", "lumo.requirements", "需求空间"],
  ["@lumo-app/deploy", "lumo.deploy", "部署空间"],
  ["@lumo-app/office", "lumo.office", "协作办公室"],
  ["@lumo-app/team-console", "lumo.team-console", "团队执行台"],
  ["@lumo-app/skydive", "lumo.skydive", "Skydive 电脑操作"],
])
  test(`${pluginName}: official releases require published npm metadata, verified payload and publisher ownership`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "lumo-official-"));
    const dbPath = join(dir, "lumo.sqlite");
    const account = { email: "test-admin", password: "integration-test-pass" };
    let app;
    try {
      app = await createApp({ database: dbPath, admin: account });
      await app.close();
      app = null;
      const db = database(dbPath);
      const { id } = db.prepare("SELECT id FROM users WHERE email=?").get(account.email);
      db.close();
      const manifest: {
        apiVersion: number;
        id: string;
        version: string;
        name: string;
        permissions: string[];
        panel?: string;
        entry?: string;
        contributes?: Record<string, { id: string; label: string }>;
        minimumClientVersion?: string;
      } = {
        apiVersion: 1,
        id: pluginId,
        version: "0.1.2",
        name: pluginName,
        permissions: ["knowledge.read"],
        panel: "panel.html",
      };
      if (pluginId === "lumo.agentplay")
        manifest.permissions = [
          "execution.read",
          "execution.history",
          "execution.projects",
          "storage",
        ];
      if (pluginId === "lumo.skydive") {
        delete manifest.panel;
        manifest.entry = "index.js";
        manifest.permissions = ["computer.control"];
        manifest.minimumClientVersion = "0.1.71";
      }
      if (pluginId === "lumo.team-console") {
        manifest.permissions = ["session.read"];
        manifest.contributes = { tool: { id: "team-console", label: "团队执行台" } };
        manifest.minimumClientVersion = "0.1.45";
      }
      if (pluginId === "lumo.figma") {
        manifest.permissions = [
          "figma.read",
          "composer.write",
          "storage",
          "design.read",
          "design.write",
        ];
        manifest.contributes = { tool: { id: "figma-design", label: "设计稿" } };
        manifest.minimumClientVersion = "0.1.14";
      }
      if (pluginId === "lumo.deploy") {
        manifest.permissions = [
          "deploy.read",
          "deploy.manage",
          "session.read",
          "composer.write",
          "agent.tools",
        ];
        manifest.contributes = {
          sidebar: { id: "deploy", label: "部署空间" },
          tool: { id: "deploy", label: "部署环境" },
        };
      }
      if (pluginId === "lumo.requirements") {
        manifest.permissions = [
          "requirements.read",
          "requirements.write",
          "session.read",
          "storage",
          "composer.write",
          "agent.tools",
        ];
        manifest.contributes = {
          sidebar: { id: "requirements-hub", label: "需求空间" },
          tool: { id: "requirements-detail", label: "需求" },
        };
      }
      const metadata = {
        name: packageName,
        version: manifest.version,
        lumo: { publisherId: id, manifest },
      };
      const pkg = join(dir, "package");
      await mkdir(pkg);
      await writeFile(join(pkg, "lumo.plugin.json"), JSON.stringify(manifest));
      await writeFile(join(pkg, "package.json"), JSON.stringify(metadata));
      const entry = manifest.entry || "panel.html";
      await writeFile(
        join(pkg, entry),
        manifest.entry ? 'export const backend = "skydive";' : "<h1>Official</h1>",
      );
      const packagePath = join(dir, "official.tgz");
      const pack = () => tarCreate({ cwd: dir, gzip: true, file: packagePath }, ["package"]);
      await pack();
      let bytes = await readFile(packagePath);
      const dist = {
        tarball: `https://registry.npmjs.org/${packageName}/-/${packageName.split("/").at(-1)}-0.1.2.tgz`,
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      };
      const calls = [];
      const options = {
        dbPath,
        packageName: metadata.name,
        version: metadata.version,
        adminAccount: account.email,
        fetcher: async (url, init) => {
          calls.push(url);
          assert.equal(init.redirect, "error");
          if (url === `https://registry.npmjs.org/${encodeURIComponent(packageName)}/0.1.2`)
            return Response.json({
              ...metadata,
              lumo: {
                manifest: Object.fromEntries(Object.entries(metadata.lumo.manifest).reverse()),
                publisherId: metadata.lumo.publisherId,
              },
              dist,
            });
          assert.equal(url, dist.tarball);
          return new Response(bytes);
        },
      };
      await assert.rejects(
        publishOfficialPlugin({
          ...options,
          fetcher: async () => new Response("", { status: 404 }),
        }),
        /先公开发布/,
      );
      const validURL = dist.tarball;
      dist.tarball = "https://203.0.113.10/plugins/knowledge.tgz";
      await assert.rejects(publishOfficialPlugin(options), /必须来自 npm/);
      dist.tarball = validURL;
      const validIntegrity = dist.integrity;
      dist.integrity = "sha512-bad";
      await assert.rejects(publishOfficialPlugin(options), /完整性/);
      dist.integrity = validIntegrity;
      await assert.rejects(
        publishOfficialPlugin({ ...options, adminAccount: "unknown" }),
        /管理员/,
      );
      const legacyDB = database(dbPath);
      legacyDB
        .prepare(
          "INSERT INTO plugins(id,package_name,owner,official,status,created,updated) VALUES(?,?,?,1,'published',0,0)",
        )
        .run(
          manifest.id,
          packageName === "@lumo-app/knowledge-studio" ? "@lumo/knowledge-studio" : packageName,
          id,
        );
      legacyDB
        .prepare(
          "INSERT INTO releases(plugin_id,version,manifest,tarball,integrity,status,created) VALUES(?,?,?,?,?,'published',0)",
        )
        .run(
          manifest.id,
          "0.1.1",
          JSON.stringify({ ...manifest, version: "0.1.1" }),
          "https://203.0.113.10/plugins/legacy.tgz",
          validIntegrity,
        );
      legacyDB.close();
      const release = await publishOfficialPlugin(options);
      assert.equal(release.tarball, dist.tarball);
      assert.equal(release.integrity, dist.integrity);
      assert.deepEqual(await publishOfficialPlugin(options), release);
      assert.ok(calls.every((url) => new URL(url).origin === "https://registry.npmjs.org"));
      app = await createApp({ database: dbPath });
      const catalog = (await app.inject("/v1/plugins")).json().plugins;
      assert.equal(catalog[0].packageName, metadata.name);
      assert.equal(catalog.length, 1);
      assert.equal(catalog[0].official, true);
      assert.equal(catalog[0].tarball, dist.tarball);
      const versions = (await app.inject(`/v1/plugins/${manifest.id}`)).json().versions;
      assert.deepEqual(
        versions.map((release) => release.version),
        ["0.1.2"],
      );
      await app.close();
      app = null;
      await writeFile(
        join(pkg, entry),
        manifest.entry ? 'export const backend = "changed";' : "<h1>Different content</h1>",
      );
      await pack();
      bytes = await readFile(packagePath);
      dist.integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
      await assert.rejects(publishOfficialPlugin(options), /不可覆盖/);
      metadata.lumo.publisherId = "wrong-publisher";
      await writeFile(join(pkg, "package.json"), JSON.stringify(metadata));
      await pack();
      bytes = await readFile(packagePath);
      dist.integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
      await assert.rejects(publishOfficialPlugin(options), /publisherId/);
    } finally {
      if (app) await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
