import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import semver from "semver";

interface Installer {
  platform: string;
  version: string;
  url: string;
  downloadUrl?: string;
  releaseVersion?: string;
  bytes: number;
  sha256: string;
}

function githubRelease(item: Installer) {
  const url = item?.downloadUrl && clientDownloadURL(item);
  const match =
    url && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/v([^/]+)\//.exec(url);
  if (match && semver.valid(match[2])) return { repository: match[1], version: match[2] };
}

function releaseVersion(item: Installer) {
  // The Android version belongs to the APK, while the admin status belongs to the release that shipped it.
  return item.platform === "android"
    ? (githubRelease(item)?.version ?? item.releaseVersion)
    : item.version;
}

export function registerDownloads(
  app: FastifyInstance,
  { db, directory, fetcher }: { db: DatabaseSync; directory: string; fetcher: typeof fetch },
) {
  async function readMetadata(filename: string) {
    try {
      return JSON.parse(await readFile(join(directory, filename), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const releaseStatuses = () =>
    new Map(
      db
        .prepare("SELECT version, status FROM client_releases")
        .all()
        .map(({ version, status }) => [String(version), status]),
    );
  function visible(item: Installer, statuses: ReturnType<typeof releaseStatuses>) {
    const version = releaseVersion(item);
    const status = version && statuses.get(version);
    return !status || status === "published";
  }

  // Releases synchronized before installer history was recorded still have their
  // original manifest attached to the immutable GitHub release.
  const githubManifests = new Map<string, Promise<Installer[]>>();
  function loadGithubManifest(repository: string, version: string, signal: AbortSignal) {
    const url = `https://github.com/${repository}/releases/download/v${version}/latest.json`;
    if (!githubManifests.has(url)) {
      githubManifests.set(
        url,
        (async () => {
          const response = await fetcher(url, { signal });
          if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
          const manifest = await response.json();
          return (manifest.artifacts as Installer[]).filter((item) => {
            const source = githubRelease(item);
            return (
              source?.repository === repository &&
              source.version === version &&
              typeof item.platform === "string" &&
              semver.valid(item.version) &&
              (item.platform === "android" || item.version === version) &&
              Number.isSafeInteger(item.bytes) &&
              item.bytes > 0 &&
              /^[a-f0-9]{64}$/.test(item.sha256)
            );
          });
        })().catch((error) => {
          githubManifests.delete(url);
          if (!signal.aborted)
            app.log.warn(
              { err: error, repository, version },
              "Unable to read historical download manifest",
            );
          return [];
        }),
      );
    }
    return githubManifests.get(url)!;
  }

  app.get("/downloads/latest.json", async (_request, reply) => {
    const manifest = await readMetadata("latest.json");
    if (!manifest) return reply.code(404).send();
    const statuses = releaseStatuses();
    const artifacts = new Map<string, Installer>();
    const missing = new Map<string, { repository: string; version: string }>();
    const history: Installer[] = manifest.history ?? [];
    for (const item of manifest.artifacts as Installer[]) {
      const candidate = visible(item, statuses)
        ? item
        : history
            .filter((entry) => entry.platform === item.platform && visible(entry, statuses))
            .sort((a, b) => semver.rcompare(a.version, b.version))[0];
      if (candidate) artifacts.set(item.platform, candidate);
      else {
        const source = githubRelease(item);
        if (source) missing.set(item.platform, source);
      }
    }
    if (missing.size) {
      const signal = AbortSignal.timeout(5000);
      const versions = [...statuses]
        .filter(([version, status]) => status === "published" && !semver.prerelease(version))
        .map(([version]) => version)
        .sort(semver.rcompare);
      for (const version of versions) {
        if (!missing.size || signal.aborted) break;
        const repositories = new Set(
          [...missing.values()]
            .filter((source) => semver.lt(version, source.version))
            .map(({ repository }) => repository),
        );
        for (const repository of repositories) {
          const archived = await loadGithubManifest(repository, version, signal);
          for (const item of archived) {
            const source = missing.get(item.platform);
            if (source?.repository === repository && semver.lt(version, source.version)) {
              artifacts.set(item.platform, item);
              missing.delete(item.platform);
            }
          }
        }
      }
    }
    return { artifacts: [...artifacts.values()] };
  });

  app.get("/downloads/preview.json", async (_request, reply) => {
    const manifest = await readMetadata("preview.json");
    if (!manifest) return reply.code(404).send();
    const statuses = releaseStatuses();
    return {
      artifacts: (manifest.artifacts as Installer[]).filter((item) => visible(item, statuses)),
    };
  });

  app.get<{ Params: { filename: string } }>("/downloads/:filename", async (request, reply) => {
    const path = "/downloads/" + request.params.filename;
    const redirects = await readMetadata("github-redirects.json");
    const url = clientDownloadURL({ url: path, downloadUrl: redirects?.[path] });
    if (!url || url === path) return reply.code(404).send();
    return reply.redirect(url);
  });
}
