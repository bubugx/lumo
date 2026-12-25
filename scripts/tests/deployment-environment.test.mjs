import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { deploymentBash } from "./deployment-bash.mjs";
import {
  deploymentAdmin,
  deploymentAsset,
  deploymentEnvironment,
  deploymentHost,
  deploymentOrigin,
  serviceOrigin,
} from "../deployment-environment.mjs";

async function fixture(run) {
  const directory = await mkdtemp(resolve(tmpdir(), "lumo-deployment-test-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("private configuration loads without replacing explicitly exported values", () =>
  fixture(async (directory) => {
    const config = resolve(directory, "operator.env");
    await writeFile(
      config,
      'LUMO_DEPLOY_HOST=deploy@203.0.113.10\nLUMO_DEPLOY_ADMIN="operator#1"\nLUMO_PUBLIC_ORIGIN=https://app.example.com\n',
    );
    const environment = deploymentEnvironment({
      LUMO_DEPLOY_CONFIG: config,
      LUMO_PUBLIC_ORIGIN: "https://override.example.com",
    });
    assert.equal(deploymentHost(environment), "deploy@203.0.113.10");
    assert.equal(deploymentAdmin(environment), "operator#1");
    assert.equal(environment.LUMO_PUBLIC_ORIGIN, "https://override.example.com");
    assert.equal(
      deploymentAdmin({ ...environment, LUMO_ADMIN_EMAIL: "other@example.com" }),
      "other@example.com",
    );
  }));

test("explicit missing configuration fails instead of selecting another target", () =>
  fixture(async (directory) => {
    assert.throws(
      () => deploymentEnvironment({ LUMO_DEPLOY_CONFIG: resolve(directory, "missing.env") }),
      { code: "ENOENT" },
    );
  }));

test("deployment requires an explicit host and administrator", () => {
  for (const host of [
    undefined,
    "",
    "-oProxyCommand=example",
    "deploy@example.com\nother",
    "deploy@ example.com",
  ]) {
    assert.throws(() => deploymentHost({ LUMO_DEPLOY_HOST: host }));
  }
  assert.throws(() => deploymentAdmin({}));
});

test("published origins require HTTPS and only local builds can opt into loopback HTTP", () => {
  assert.equal(
    deploymentOrigin({ LUMO_PUBLIC_ORIGIN: "https://Lumo.example.com:8443/" }),
    "https://lumo.example.com:8443",
  );
  for (const value of [
    undefined,
    "http://localhost:4545",
    "http://lumo.example.com",
    "https://a:b@lumo.example.com",
    "https://lumo.example.com/api",
    "https://lumo.example.com/?",
    "https://lumo.example.com/#",
  ]) {
    assert.throws(() => deploymentOrigin({ LUMO_PUBLIC_ORIGIN: value }), /LUMO_PUBLIC_ORIGIN/);
  }
  assert.equal(
    serviceOrigin("http://[::1]:4545/", "VITE_LUMO_API", { allowLoopback: true }),
    "http://[::1]:4545",
  );
});

test("actual staging copy excludes operator configuration and keys, retains generic source and examples", () =>
  fixture(async (directory) => {
    const source = resolve(directory, "source"),
      target = resolve(directory, "target");
    await mkdir(source);
    const files = [
      ".env",
      ".env.local",
      ".env.production",
      "runtime.env",
      "deploy.env",
      "server.key",
      "server.pem",
      "release.keystore",
      "signing.p8",
      ".env.local.example",
      "nginx.conf",
      "activate.sh",
    ];
    for (const file of files) await writeFile(resolve(source, file), "fixture");
    await mkdir(resolve(source, ".ssh"));
    await writeFile(resolve(source, ".ssh/id_rsa"), "fixture");
    await cp(source, target, { recursive: true, filter: deploymentAsset });
    assert.deepEqual((await readdir(target)).sort(), [
      ".env.local.example",
      "activate.sh",
      "nginx.conf",
    ]);
  }));

test("Bash loads the same private configuration and renders the template without modifying source", () =>
  fixture(async (directory) => {
    const config = resolve(directory, "operator.env"),
      template = resolve(directory, "nginx.conf"),
      target = resolve(directory, "rendered.conf");
    await writeFile(config, "LUMO_PUBLIC_ORIGIN=https://app.example.com\n");
    const original = "# 测试\r\nserver { server_name __LUMO_SERVER_NAME__; }\n";
    await writeFile(template, original);
    const environment = { ...process.env, LUMO_DEPLOY_CONFIG: config };
    for (const key of ["LUMO_PUBLIC_ORIGIN", "LUMO_TLS_IP", "LUMO_TLS_DOMAIN", "LUMO_DEPLOY_ADMIN"])
      delete environment[key];
    const bash = deploymentBash();
    const render = (env) => {
      const result = spawnSync(
        bash,
        [resolve(import.meta.dirname, "../../deploy/install-nginx.sh"), template, target],
        { env, encoding: "utf8" },
      );
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
    };
    render(environment);
    assert.equal(
      await readFile(target, "utf8"),
      original.replace("__LUMO_SERVER_NAME__", "app.example.com"),
    );
    render({ ...environment, LUMO_PUBLIC_ORIGIN: "https://override.example.com" });
    assert.equal(
      await readFile(target, "utf8"),
      original.replace("__LUMO_SERVER_NAME__", "override.example.com"),
    );
    for (const source of ["\r\nLUMO_TLS_IP=203.0.113.10\r\n", "LUMO_TLS_IP=203.0.113.10\r\n"]) {
      await writeFile(config, source);
      render(environment);
      assert.equal(
        await readFile(target, "utf8"),
        original.replace("__LUMO_SERVER_NAME__", "203.0.113.10"),
      );
      render({ ...environment, LUMO_TLS_IP: "203.0.113.20" });
      assert.equal(
        await readFile(target, "utf8"),
        original.replace("__LUMO_SERVER_NAME__", "203.0.113.20"),
      );
      assert.equal(await readFile(config, "utf8"), source);
    }
    assert.equal(await readFile(template, "utf8"), original);

    // Preserve the original line endings and the absence of a final newline.
    await writeFile(config, "LUMO_TLS_IP=203.0.113.20\n");
    for (const [eol, end] of [
      ["\n", "\n"],
      ["\r\n", "\r\n"],
      ["\r\n", ""],
    ]) {
      const input = Buffer.from("# 站点" + eol + "server_name __LUMO_SERVER_NAME__;" + end);
      await writeFile(template, input);
      render(environment);
      assert.deepEqual(
        await readFile(target),
        Buffer.from("# 站点" + eol + "server_name 203.0.113.20;" + end),
      );
      assert.deepEqual(await readFile(template), input);
    }
  }));
