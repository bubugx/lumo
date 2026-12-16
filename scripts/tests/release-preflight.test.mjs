import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { verifyMacosCertificate, verifyUpdaterSigning } from "../release-preflight.mjs";

test("updater preflight signs a real probe, rejects a different public key and hides private-key errors", async (t) => {
  const directory = await mkdtemp(resolve(tmpdir(), "lumo-preflight-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = resolve(import.meta.dirname, "../../node_modules/@tauri-apps/cli/tauri.js");
  const key = async (name) => {
    const file = resolve(directory, name);
    execFileSync(process.execPath, [cli, "signer", "generate", "--ci", "--write-keys", file], {
      stdio: "pipe",
    });
    return {
      privateKey: await readFile(file, "utf8"),
      publicKey: await readFile(file + ".pub", "utf8"),
    };
  };
  const first = await key("first.key"),
    second = await key("second.key");
  const environment = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: first.privateKey,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
    LUMO_UPDATER_PUBLIC_KEY: first.publicKey,
  };
  await verifyUpdaterSigning(environment);
  await assert.rejects(
    verifyUpdaterSigning({ ...environment, LUMO_UPDATER_PUBLIC_KEY: second.publicKey }),
    /Signature key mismatch/,
  );
  await assert.rejects(
    verifyUpdaterSigning({
      ...environment,
      TAURI_SIGNING_PRIVATE_KEY: "private-canary-do-not-print",
    }),
    (error) => {
      assert.match(error.message, /Updater signing failed/);
      assert.doesNotMatch(error.message, /private-canary/);
      return true;
    },
  );
  await assert.rejects(verifyUpdaterSigning({}), /existing updater private key/);
});

test(
  "macOS certificate preflight rejects malformed certificates before import",
  { skip: process.platform !== "darwin" },
  async () => {
    await assert.rejects(
      verifyMacosCertificate({ APPLE_CERTIFICATE: "not-base64!" }),
      /P12 as base64/,
    );
    await assert.rejects(
      verifyMacosCertificate({ APPLE_CERTIFICATE: "YWJj" }),
      /APPLE_CERTIFICATE_PASSWORD/,
    );
    await assert.rejects(
      verifyMacosCertificate({
        ...process.env,
        APPLE_CERTIFICATE: "YWJj",
        APPLE_CERTIFICATE_PASSWORD: "invalid-canary",
      }),
      (error) => {
        assert.match(error.message, /certificate preflight failed/);
        assert.doesNotMatch(error.message, /invalid-canary/);
        return true;
      },
    );
  },
);
