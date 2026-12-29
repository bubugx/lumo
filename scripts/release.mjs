import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  deploymentEnvironment,
  deploymentHost,
  deploymentOrigin,
} from "./deployment-environment.mjs";
import { githubClient } from "./lib/release-github.mjs";
import { publishedRelease, verifyDistribution } from "./lib/release-distribution.mjs";
import { markReleasePr, retireBetaRelease } from "./lib/release-publication.mjs";
import { isBetaRelease } from "./lib/release-version.mjs";

const { values } = parseArgs({
  options: {
    tag: { type: "string" },
    verify: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help || !values.tag) {
  console.log("pnpm run release --tag v0.1.70 --verify");
  console.log(
    "Register a published GitHub release on the Lumo server; --verify also checks public downloads, signatures and update feeds.",
  );
  if (!values.help) process.exitCode = 1;
} else {
  const environment = deploymentEnvironment();
  deploymentHost(environment);
  const repository = environment.LUMO_GITHUB_REPOSITORY;
  const api = githubClient(repository, { token: environment.GH_TOKEN });
  const release = await publishedRelease({
    api,
    repository,
    tag: values.tag,
    expectedSourceSha: environment.LUMO_RELEASE_SHA,
    expectedOrigin: deploymentOrigin(environment),
  });
  const temporary = !environment.LUMO_CLIENT_OUTPUT;
  const directory = temporary
    ? await mkdtemp(join(tmpdir(), "lumo-release-"))
    : resolve(environment.LUMO_CLIENT_OUTPUT);
  await mkdir(directory, { recursive: true });
  const beta = isBetaRelease(values.tag);
  const report = { tag: values.tag, sourceSha: release.sourceSha, passed: false, checks: [] };
  const run = (script, ...args) =>
    new Promise((done, reject) => {
      const child = spawn(process.execPath, ["--experimental-strip-types", script, ...args], {
        env: { ...environment, LUMO_CLIENT_OUTPUT: directory, LUMO_DOWNLOAD_METADATA_ONLY: "1" },
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? done() : reject(Error(`${script} exited ${code}`)),
      );
    });
  try {
    await writeFile(join(directory, "latest.json"), JSON.stringify(release.latest, null, 2) + "\n");
    await writeFile(
      join(directory, "updates.json"),
      JSON.stringify(release.updates, null, 2) + "\n",
    );
    if (release.provenance)
      await writeFile(
        join(directory, "release-provenance.json"),
        JSON.stringify(release.provenance, null, 2) + "\n",
      );
    // The download publisher rejects stale versions before the update DB changes.
    await run("scripts/publish-downloads.mjs", ...(beta ? ["--preview"] : []));
    if (!beta) await run("scripts/publish-client-update-over-ssh.mjs");
    if (values.verify)
      await verifyDistribution({
        ...release,
        origin: deploymentOrigin(environment),
        publicKey: environment.LUMO_UPDATER_PUBLIC_KEY,
        onCheck: (check) => {
          report.checks.push(check);
          console.log("PASS " + check);
        },
      });
    if (!beta && values.verify && (await retireBetaRelease(api, values.tag))) {
      const check = `Closed GitHub prerelease ${values.tag}-beta`;
      report.checks.push(check);
      console.log("PASS " + check);
    }
    if (!beta && environment.GITHUB_ACTIONS === "true") await markReleasePr(api, release.sourceSha);
    report.passed = true;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    await writeFile(
      join(directory, "distribution-verification.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    if (temporary) await rm(directory, { recursive: true, force: true });
  }
}
