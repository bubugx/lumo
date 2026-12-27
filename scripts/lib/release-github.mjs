import { releaseBase } from "./release-location.mjs";
import { setTimeout as delay } from "node:timers/promises";

export class GitHubApiError extends Error {
  constructor({ method, path, status, requestId, message, permissions }) {
    super(
      `GitHub ${method} ${path.split("?")[0]} failed (HTTP ${status})` +
        (requestId ? `; request ${requestId}` : "") +
        (message ? `; ${message}` : "") +
        (permissions ? `; required permissions: ${permissions}` : "") +
        (status === 403
          ? "; check the publication credential, repository rules and API rate limits"
          : ""),
    );
    this.name = "GitHubApiError";
    Object.assign(this, { method, path: path.split("?")[0], status, requestId });
  }
}

export function githubClient(
  repository,
  {
    token = process.env.GH_TOKEN,
    fetch: request = fetch,
    sleep = delay,
    timeout = 30_000,
    readAttempts = 3,
  } = {},
) {
  releaseBase(repository, "v0.0.0");
  if (
    !Number.isInteger(timeout) ||
    timeout <= 0 ||
    !Number.isInteger(readAttempts) ||
    readAttempts < 1 ||
    readAttempts > 3
  )
    throw Error("Invalid GitHub read timeout or attempt limit");
  return async (
    path,
    { method = "GET", body, binary = false, missing = false, upload = false } = {},
  ) => {
    const origin = upload ? "https://uploads.github.com" : "https://api.github.com";
    const options = {
      method,
      headers: {
        Accept: binary ? "application/octet-stream" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Lumo-release",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined
          ? {
              "Content-Type": Buffer.isBuffer(body)
                ? "application/octet-stream"
                : "application/json",
            }
          : {}),
      },
      ...(body !== undefined ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
    };
    // Retry reads only. An interrupted POST may already have created a release
    // or an asset; publication recovery reconciles those writes against GitHub.
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await request(`${origin}/repos/${repository}${path ? `/${path}` : ""}`, {
          ...options,
          signal: AbortSignal.timeout(upload || binary ? 300_000 : timeout),
        });
        if (response.status === 404 && missing) return undefined;
        if (response.ok) {
          if (response.status === 204) return undefined;
          return binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
        }
      } catch (error) {
        if (
          method !== "GET" ||
          attempt >= readAttempts - 1 ||
          !["TypeError", "TimeoutError", "AbortError"].includes(error.name)
        )
          throw error;
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      const retryAfter = response.headers.get("retry-after");
      const retrySeconds = retryAfter === null ? 2 ** attempt : Number(retryAfter);
      const transient =
        [429, 500, 502, 503, 504].includes(response.status) ||
        (response.status === 403 &&
          (retryAfter !== null || response.headers.get("x-ratelimit-remaining") === "0"));
      if (
        method === "GET" &&
        attempt < readAttempts - 1 &&
        transient &&
        Number.isFinite(retrySeconds) &&
        retrySeconds >= 0 &&
        retrySeconds <= 5
      ) {
        await response.body?.cancel();
        await sleep(retrySeconds * 1000);
        continue;
      }
      const requestId = response.headers.get("x-github-request-id");
      let message;
      try {
        const details = await response.json();
        if (typeof details.message === "string") {
          message = details.message;
          if (token) message = message.replaceAll(token, "[redacted]");
          message = message
            .replace(/Bearer\s+\S+|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/gi, "[redacted]")
            .replace(/\p{Cc}/gu, " ")
            .slice(0, 500);
        }
      } catch {
        await response.body?.cancel().catch(() => {});
      }
      throw new GitHubApiError({
        method,
        path,
        status: response.status,
        requestId,
        message,
        permissions: response.headers.get("x-accepted-github-permissions"),
      });
    }
  };
}

export async function tagCommit(api, tag) {
  let ref = await api(`git/ref/tags/${encodeURIComponent(tag)}`, { missing: true });
  if (!ref) return undefined;
  for (let depth = 0; depth < 5; depth++) {
    if (ref.object?.type === "commit" && /^[a-f0-9]{40}$/.test(ref.object.sha))
      return ref.object.sha;
    if (ref.object?.type !== "tag" || !/^[a-f0-9]{40}$/.test(ref.object.sha)) break;
    ref = await api(`git/tags/${ref.object.sha}`);
  }
  throw Error("Release tag does not resolve to a commit");
}

export const versionTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function verifiedRun(run, repository, sha, branch) {
  return (
    run.head_sha === sha &&
    run.head_branch === branch &&
    (run.event === "push" || (branch === "main" && run.event === "workflow_dispatch")) &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    run.head_repository?.full_name === repository
  );
}

export function verifiedMainRun(run, repository, sha) {
  return verifiedRun(run, repository, sha, "main");
}

export async function requireVerifiedRelease(api, repository, sha, branch) {
  if (!branch.startsWith("release/") || !versionTag.test(branch.slice("release/".length)))
    throw Error("Invalid versioned release branch");
  const runs = await api(
    `actions/workflows/verify.yml/runs?head_sha=${sha}&branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=100`,
  );
  if (!runs.workflow_runs.some((run) => verifiedRun(run, repository, sha, branch)))
    throw Error(`Wait for a successful Verify push run on ${branch} at ${sha}`);
}

export async function requireVerifiedMain(api, repository, sha, runId) {
  if (runId) {
    const run = await api(`actions/runs/${runId}`);
    if (!verifiedMainRun(run, repository, sha) || run.path !== ".github/workflows/verify.yml")
      throw Error("Release source requires a successful Verify run on main in this repository");
    return;
  }
  if (!(await hasVerifiedMain(api, repository, sha)))
    throw Error(`No successful main Verify run for ${sha}; wait for verification before releasing`);
}

export async function hasVerifiedMain(api, repository, sha) {
  const runs = await api(
    `actions/workflows/verify.yml/runs?head_sha=${sha}&branch=main&status=success&per_page=100`,
  );
  return runs.workflow_runs.some((run) => verifiedMainRun(run, repository, sha));
}

export async function requireReusableBuild(api, repository, runId) {
  if (!/^[1-9]\d*$/.test(String(runId))) throw Error("Invalid artifact run ID");
  const run = await api(`actions/runs/${runId}`);
  const taggedRun = run.event === "push" && versionTag.test(run.head_branch || "");
  const recoveryRun =
    run.path === ".github/workflows/macos-release-recovery.yml" &&
    run.event === "workflow_dispatch" &&
    (versionTag.test(run.head_branch || "") || run.head_branch === "main");
  const mainRun =
    run.head_branch === "main" && ["workflow_run", "workflow_dispatch"].includes(run.event);
  if (
    run.head_repository?.full_name !== repository ||
    ![
      ".github/workflows/client-release.yml",
      ".github/workflows/macos-release-recovery.yml",
    ].includes(run.path) ||
    (!taggedRun && !recoveryRun && !mainRun) ||
    run.status !== "completed"
  )
    throw Error("Artifact reuse requires a completed Client release run from this repository");
  if (taggedRun || (recoveryRun && versionTag.test(run.head_branch || ""))) {
    if ((await tagCommit(api, run.head_branch)) !== run.head_sha)
      throw Error("The original release run no longer matches its tag");
    await requireVerifiedRelease(api, repository, run.head_sha, `release/${run.head_branch}`);
  } else {
    await requireVerifiedMain(api, repository, run.head_sha);
  }
  const jobs = [];
  for (let page = 1; ; page++) {
    const batch = await api(`actions/runs/${runId}/jobs?filter=all&per_page=100&page=${page}`);
    jobs.push(...batch.jobs);
    if (batch.jobs.length < 100) break;
  }
  for (const platform of ["mac-arm64", "mac-x64", "windows-x64", "android"]) {
    if (
      !jobs.some(
        (job) =>
          (job.name.startsWith(`build (${platform},`) ||
            job.name.includes(`/ build (${platform},`)) &&
          job.conclusion === "success",
      )
    )
      throw Error(`Artifact reuse requires a successful ${platform} build`);
  }
  const artifacts = [];
  for (let page = 1; ; page++) {
    const batch = await api(`actions/runs/${runId}/artifacts?per_page=100&page=${page}`);
    artifacts.push(...batch.artifacts);
    if (batch.artifacts.length < 100) break;
  }
  for (const platform of ["mac-arm64", "mac-x64", "windows-x64", "android"]) {
    if (!artifacts.some((artifact) => artifact.name === `client-${platform}` && !artifact.expired))
      throw Error(`Artifact reuse requires an unexpired client-${platform} archive`);
  }
}
