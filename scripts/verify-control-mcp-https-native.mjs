// Public TLS acceptance with isolated fixture data. Temporarily routes only the
// exact MCP/OAuth paths; restores the original Nginx configuration in finally.
// Requires an already authenticated SSH ControlMaster. Never reads TLS keys.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { deploymentEnvironment, deploymentHost, serviceOrigin } from "./deployment-environment.mjs";
const environment = deploymentEnvironment();

const origin = serviceOrigin(
  environment.LUMO_QA_CONTROL_ORIGIN || environment.LUMO_PUBLIC_ORIGIN,
  "LUMO_QA_CONTROL_ORIGIN or LUMO_PUBLIC_ORIGIN",
);
const url = new URL(origin);
assert.equal(url.origin, origin, "Use an exact HTTPS origin");
assert.equal(url.protocol, "https:");
assert.ok(!url.username && !url.password);
const target = deploymentHost(environment);
const socket = environment.LUMO_SSH_CONTROL || "/tmp/lumo-release-control";
const config = environment.LUMO_QA_NGINX_CONFIG || "/etc/nginx/conf.d/lumo-domain.conf";
assert.match(config, /^\/etc\/nginx\/[a-zA-Z0-9_./-]+$/);
const args = ["-S", socket, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const ssh = (command, input) =>
  execFileSync("ssh", [...args, target, command], {
    input,
    encoding: "utf8",
    timeout: 20000,
    stdio: ["pipe", "pipe", "pipe"],
  });
const control = (op, forward) =>
  execFileSync("ssh", [...args, "-O", op, "-R", forward, target], {
    encoding: "utf8",
    timeout: 10000,
  }).trim();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const id = randomUUID().replaceAll("-", "");
const backup = `/etc/nginx/.lumo-control-${id}.backup`,
  candidate = `/etc/nginx/.lumo-control-${id}.candidate`;
const resultFile = resolve("work/agent-install-research/control-mcp-https-native-result.json");
const paths = [
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
  "/authorize",
  "/consent/poll",
  "/token",
  "/mcp",
];
const beforeHealth = await fetch(origin + "/health");
assert.equal(beforeHealth.status, 200);
const beforePage = await fetch(origin + "/");
assert.equal(beforePage.status, 200);
const pageHash = sha(await beforePage.text());
const original = ssh("cat " + quote(config));
assert.ok(
  original.includes("server_name " + url.hostname + " "),
  "Selected virtual host must serve the configured origin",
);
for (const path of paths)
  assert.ok(
    !original.includes("location = " + path + " "),
    "Existing route would be shadowed: " + path,
  );
const reserve = createServer();
await new Promise((done, reject) => {
  reserve.once("error", reject);
  reserve.listen(0, "127.0.0.1", done);
});
const port = reserve.address().port;
await new Promise((done) => reserve.close(done));
let remotePort,
  installed = false,
  expected,
  child,
  report;
const restore = () => {
  if (!installed) return;
  // Never clobber a concurrent deployment. Retain the backup and report a
  // specific cleanup failure if someone changed this exact virtual host.
  const current = ssh("cat " + quote(config));
  assert.equal(
    sha(current),
    sha(expected),
    "Nginx changed during QA; preserved backup at " + backup,
  );
  ssh(`install -m 644 ${quote(backup)} ${quote(config)} && nginx -t && systemctl reload nginx`);
  assert.equal(sha(ssh("cat " + quote(config))), sha(original));
  installed = false;
};
try {
  remotePort = Number(control("forward", `127.0.0.1:0:127.0.0.1:${port}`));
  assert.ok(
    Number.isInteger(remotePort) && remotePort >= 1024 && remotePort <= 65535,
    "Remote tunnel port not allocated",
  );
  const routes = paths
    .map(
      (path) => `    location = ${path} {
        access_log off;
        client_max_body_size 256k;
        proxy_pass http://127.0.0.1:${remotePort};
        proxy_http_version 1.1;
        proxy_set_header Host ${JSON.stringify(url.host)};
        proxy_set_header Connection "";
        proxy_set_header Forwarded "";
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header X-Forwarded-Proto "";
        proxy_buffering off;
        proxy_redirect off;
        proxy_read_timeout 20s;
    }`,
    )
    .join("\n");
  expected = original.replace(
    "    location ^~ /.well-known/acme-challenge/",
    `    # Lumo isolated HTTPS acceptance ${id}\n${routes}\n    location ^~ /.well-known/acme-challenge/`,
  );
  assert.notEqual(expected, original);
  ssh(`umask 077; cat > ${quote(candidate)}`, expected);
  // Snapshot and compare before the mutation, then validate before reload.
  ssh(
    `test "$(sha256sum ${quote(config)} | cut -d ' ' -f1)" = ${quote(sha(original))} && cp -p ${quote(config)} ${quote(backup)}`,
  );
  installed = true;
  try {
    ssh(
      `install -m 644 ${quote(candidate)} ${quote(config)} && nginx -t && systemctl reload nginx`,
    );
  } catch (error) {
    ssh(`install -m 644 ${quote(backup)} ${quote(config)} && nginx -t && systemctl reload nginx`);
    installed = false;
    throw error;
  }
  console.log("HTTPS_QA_PROXY_READY", JSON.stringify({ origin, localPort: port, remotePort }));
  child = spawn(process.execPath, [resolve("scripts/verify-control-mcp-native.mjs")], {
    stdio: "inherit",
    env: {
      ...environment,
      LUMO_QA_CONTROL_ORIGIN: origin,
      LUMO_QA_CONTROL_PORT: String(port),
      LUMO_QA_CONTROL_RESULT: resultFile,
    },
  });
  const code = await new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", done);
  });
  assert.equal(code, 0, "Native HTTPS acceptance failed");
  report = JSON.parse(await readFile(resultFile, "utf8"));
  assert.equal(report.passed, true);
  assert.equal(report.realHttpsOAuth, true);
  assert.equal(report.httpsEndpointVerification, true);
  assert.equal(report.realCodexDelegation, true);
  assert.equal(report.externalCrashRecovery, true);
  for (const key of [
    "independentSdkOAuth",
    "independentSdkDiscovery",
    "independentSdkDelegation",
    "independentSdkTaskQuery",
    "independentSdkIdempotence",
  ])
    assert.equal(report[key], true, key);
} finally {
  child?.kill();
  try {
    restore();
  } finally {
    if (remotePort) {
      // OpenSSH records the original port=0 request. Cancelling the allocated
      // port may print an error yet still return exit=0; inspect the remote socket.
      control("cancel", `127.0.0.1:0:127.0.0.1:${port}`);
      const sockets = ssh(`ss -H -lnt 'sport = :${remotePort}'`);
      assert.equal(sockets.trim(), "", "QA tunnel is still listening");
    }
    if (!installed) ssh(`rm -f ${quote(candidate)} ${quote(backup)}`);
  }
}
const afterPage = await fetch(origin + "/");
assert.equal(sha(await afterPage.text()), pageHash, "Website changed during isolated QA");
assert.equal((await fetch(origin + "/health")).status, 200);
const cleaned = ssh("cat " + quote(config));
assert.equal(sha(cleaned), sha(original));
await writeFile(
  resultFile,
  JSON.stringify(
    {
      ...report,
      publicOrigin: origin,
      nginxRestored: true,
      tunnelClosed: true,
      tunnelClosureEvidence: "remote ss -H -lnt: no listening socket",
      websiteUnchanged: true,
      checkedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
);
console.log("PASS_PUBLIC_HTTPS_AND_CLEANUP");
