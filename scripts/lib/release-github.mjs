import { releaseBase } from "../github-release.mjs";

export function githubClient(
  repository,
  { token = process.env.GH_TOKEN, fetch: request = fetch } = {},
) {
  releaseBase(repository, "v0.0.0");
  return async (
    path,
    { method = "GET", body, binary = false, missing = false, upload = false } = {},
  ) => {
    const origin = upload ? "https://uploads.github.com" : "https://api.github.com";
    const response = await request(`${origin}/repos/${repository}${path ? `/${path}` : ""}`, {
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
      signal: AbortSignal.timeout(upload || binary ? 300_000 : 30_000),
    });
    if (response.status === 404 && missing) return undefined;
    if (!response.ok)
      throw Error(`GitHub ${method} ${path.split("?")[0]} failed (HTTP ${response.status})`);
    if (response.status === 204) return undefined;
    return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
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

export function verifiedMainRun(run, repository, sha) {
  return (
    run.head_sha === sha &&
    run.head_branch === "main" &&
    run.event === "push" &&
    run.status === "completed" &&
    run.conclusion === "success" &&
    run.head_repository?.full_name === repository
  );
}

export async function requireVerifiedMain(api, repository, sha, runId) {
  if (runId) {
    const run = await api(`actions/runs/${runId}`);
    if (!verifiedMainRun(run, repository, sha) || run.path !== ".github/workflows/verify.yml")
      throw Error(
        "Release source requires a successful Verify push run on main in this repository",
      );
    return;
  }
  const runs = await api(
    `actions/workflows/verify.yml/runs?head_sha=${sha}&branch=main&event=push&status=success&per_page=100`,
  );
  if (!runs.workflow_runs.some((run) => verifiedMainRun(run, repository, sha)))
    throw Error(`No successful main Verify run for ${sha}; wait for verification before releasing`);
}

export async function requireReusableBuild(api, repository, runId) {
  if (!/^[1-9]\d*$/.test(String(runId))) throw Error("Invalid artifact run ID");
  const run = await api(`actions/runs/${runId}`);
  if (
    run.head_repository?.full_name !== repository ||
    run.path !== ".github/workflows/client-release.yml" ||
    run.head_branch !== "main" ||
    !["workflow_run", "workflow_dispatch"].includes(run.event) ||
    run.status !== "completed"
  )
    throw Error("Artifact reuse requires a completed Client release run on this repository's main");
  await requireVerifiedMain(api, repository, run.head_sha);
  const jobs = [];
  for (let page = 1; ; page++) {
    const batch = await api(`actions/runs/${runId}/jobs?filter=all&per_page=100&page=${page}`);
    jobs.push(...batch.jobs);
    if (batch.jobs.length < 100) break;
  }
  for (const platform of ["mac-arm64", "mac-x64", "windows-x64", "android"]) {
    if (
      !jobs.some(
        (job) => job.name.startsWith(`build (${platform},`) && job.conclusion === "success",
      )
    )
      throw Error(`Artifact reuse requires a successful ${platform} build`);
  }
}
