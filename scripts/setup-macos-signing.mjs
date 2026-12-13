// Initialize once; subsequent builds reuse the same certificate and private key.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

if (process.platform !== "darwin") throw Error("macOS signing setup requires macOS");
process.umask(0o077);
const root = resolve(import.meta.dirname, "..");
const directory = resolve(
  process.env.LUMO_MACOS_SIGNING_DIRECTORY || homedir() + "/.lumo-signing/macos",
);
mkdirSync(directory, { recursive: true, mode: 0o700 });
chmodSync(directory, 0o700);
const path = (name) => resolve(directory, name);
const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
};
if (!existsSync(path("identity.p12"))) {
  if (!process.argv.includes("--initialize"))
    throw Error(
      "Import the existing signing backup; never generate a replacement certificate for an update",
    );
  const config = resolve(root, "apps/desktop/src-tauri/macos-signing.json");
  if (existsSync(config))
    throw Error(
      "A certificate is already pinned; restore its private backup instead of replacing it",
    );
  writeFileSync(path("p12-password"), randomBytes(32).toString("base64url"), {
    mode: 0o600,
    flag: "wx",
  });
  writeFileSync(
    path("certificate.cnf"),
    `[req]\nprompt = no\ndistinguished_name = subject\nx509_extensions = signing\n[subject]\nCN = Lumo Desktop Signing\nO = Lumo\n[signing]\nbasicConstraints = critical,CA:false\nkeyUsage = critical,digitalSignature\nextendedKeyUsage = critical,codeSigning\nsubjectKeyIdentifier = hash\n`,
    { mode: 0o600 },
  );
  run("/usr/bin/openssl", [
    "req",
    "-new",
    "-x509",
    "-newkey",
    "rsa:3072",
    "-sha256",
    "-days",
    "7300",
    "-nodes",
    "-config",
    path("certificate.cnf"),
    "-keyout",
    path("private-key.pem"),
    "-out",
    path("certificate.pem"),
  ]);
  run("/usr/bin/openssl", [
    "pkcs12",
    "-export",
    "-inkey",
    path("private-key.pem"),
    "-in",
    path("certificate.pem"),
    "-name",
    "Lumo Desktop Signing",
    "-out",
    path("identity.p12"),
    "-passout",
    "file:" + path("p12-password"),
  ]);
  unlinkSync(path("private-key.pem"));
}
run("/usr/bin/openssl", [
  "x509",
  "-in",
  path("certificate.pem"),
  "-outform",
  "DER",
  "-out",
  path("certificate.cer"),
]);
const certificate = readFileSync(path("certificate.cer"));
const fingerprint = createHash("sha1").update(certificate).digest("hex").toUpperCase();
const publicConfig = resolve(root, "apps/desktop/src-tauri/macos-signing.json");
if (existsSync(publicConfig)) {
  if (JSON.parse(readFileSync(publicConfig, "utf8")).certificateSha1 !== fingerprint)
    throw Error("The local certificate does not match the published signing identity");
} else {
  writeFileSync(
    publicConfig,
    JSON.stringify(
      {
        certificateSha1: fingerprint,
        subject: "Lumo Desktop Signing",
        purpose:
          "Persistent macOS application identity; keep the same certificate for all releases",
      },
      null,
      2,
    ) + "\n",
  );
  chmodSync(publicConfig, 0o644);
  const publicCertificate = resolve(root, "apps/desktop/src-tauri/macos-signing.cer");
  writeFileSync(publicCertificate, certificate, { mode: 0o644 });
  chmodSync(publicCertificate, 0o644);
}
const keychain = path("signing.keychain-db");
if (!existsSync(path("keychain-password")))
  writeFileSync(path("keychain-password"), randomBytes(32).toString("base64url"), {
    mode: 0o600,
    flag: "wx",
  });
const password = readFileSync(path("keychain-password"), "utf8").trim();
if (!existsSync(keychain)) run("/usr/bin/security", ["create-keychain", "-p", password, keychain]);
run("/usr/bin/security", ["set-keychain-settings", "-lut", "21600", keychain]);
run("/usr/bin/security", ["unlock-keychain", "-p", password, keychain]);
run("/usr/bin/security", [
  "import",
  path("identity.p12"),
  "-k",
  keychain,
  "-P",
  readFileSync(path("p12-password"), "utf8").trim(),
  "-T",
  "/usr/bin/codesign",
  "-T",
  "/usr/bin/security",
]);
run("/usr/bin/security", [
  "set-key-partition-list",
  "-S",
  "apple-tool:,apple:,codesign:",
  "-k",
  password,
  keychain,
]);
const keychains = [
  ...run("/usr/bin/security", ["list-keychains", "-d", "user"]).matchAll(/"([^"]+)"/g),
].map((match) => match[1]);
run("/usr/bin/security", [
  "list-keychains",
  "-d",
  "user",
  "-s",
  ...new Set([...keychains, keychain]),
]);
const identities = run("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain]);
if (!identities.includes(fingerprint))
  throw Error("The pinned certificate and private key are not available for code signing");
console.log(
  JSON.stringify({
    ready: true,
    fingerprint,
    subject: "Lumo Desktop Signing",
    privateBackupDirectory: directory,
    publicCertificate: "apps/desktop/src-tauri/macos-signing.cer",
  }),
);
