import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repositoryRoot = resolve(import.meta.dirname, "..");
export const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = new RegExp(`^##?\\s+\\[?${version.replaceAll(".", "\\.")}(?:\\]|\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) throw Error(`Missing changelog entry for ${version}`);
  const end = lines.findIndex((line, index) => index > start && /^##?\s/.test(line));
  const notes = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();
  if (!notes) throw Error(`Empty changelog entry for ${version}`);
  return notes;
}

export async function desktopReleaseVersion(root = repositoryRoot, { write = false } = {}) {
  const read = (path) => readFile(resolve(root, path), "utf8");
  const version = (await read("apps/desktop/version.txt")).trim();
  if (!stableVersion.test(version)) throw Error("Desktop version must be stable SemVer");
  const files = new Map();
  for (const path of ["apps/desktop/package.json", "apps/desktop/src-tauri/tauri.conf.json"]) {
    const text = await read(path);
    const document = JSON.parse(text);
    if (document.version !== version) {
      if (!write) throw Error(`Desktop version mismatch: ${path}`);
      document.version = version;
      files.set(path, JSON.stringify(document, null, 2) + "\n");
    }
  }
  const cargoPath = "apps/desktop/src-tauri/Cargo.toml";
  const cargo = await read(cargoPath);
  const packageBlock = cargo.match(/\[package\][\s\S]*?(?=\r?\n\[|$)/)?.[0];
  const cargoVersion = packageBlock?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (!cargoVersion) throw Error("Missing desktop Cargo package version");
  if (cargoVersion !== version) {
    if (!write) throw Error(`Desktop version mismatch: ${cargoPath}`);
    files.set(
      cargoPath,
      cargo.replace(
        packageBlock,
        packageBlock.replace(/^(version\s*=\s*)"[^"]+"/m, `$1"${version}"`),
      ),
    );
  }
  const lockPath = "apps/desktop/src-tauri/Cargo.lock";
  const lock = await read(lockPath);
  const locked = lock.match(/\[\[package\]\]\r?\nname = "lumo"\r?\nversion = "([^"]+)"/);
  if (!locked) throw Error("Missing desktop package in Cargo.lock");
  if (locked[1] !== version) {
    if (!write) throw Error(`Desktop version mismatch: ${lockPath}`);
    files.set(
      lockPath,
      lock.replace(
        locked[0],
        locked[0].replace(`version = "${locked[1]}"`, `version = "${version}"`),
      ),
    );
  }
  const manifestPath = ".release-please-manifest.json";
  const manifest = JSON.parse(await read(manifestPath));
  if (manifest["."] !== version) {
    if (!write) throw Error(`Desktop version mismatch: ${manifestPath}`);
    manifest["."] = version;
    files.set(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }
  const notesPath = `docs/releases/${version}.json`;
  let notes;
  try {
    notes = JSON.parse(await read(notesPath));
  } catch (error) {
    if (error.code !== "ENOENT" || !write) throw error;
  }
  if (write) {
    // Release Please owns the changelog; the application consumes this JSON.
    let changelog;
    try {
      changelog = await read("docs/releases/CHANGELOG.md");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (changelog) {
      notes = { version, notes: releaseNotes(changelog, version) };
      files.set(notesPath, JSON.stringify(notes, null, 2) + "\n");
    }
  }
  if (notes?.version !== version || typeof notes.notes !== "string" || !notes.notes.trim())
    throw Error(`Missing versioned update notes: ${notesPath}`);
  for (const [path, content] of files) {
    await mkdir(resolve(root, path, ".."), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  return { version, tag: "v" + version, notes: notes.notes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).some((arg) => !["--check", "--write"].includes(arg)))
    throw Error("Usage: node scripts/desktop-release-version.mjs --check|--write");
  console.log(
    JSON.stringify(
      await desktopReleaseVersion(repositoryRoot, {
        write: process.argv.includes("--write"),
      }),
    ),
  );
}
