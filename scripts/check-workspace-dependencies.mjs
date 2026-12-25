import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";

const root = new URL("..", import.meta.url);
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter((path) => path && existsSync(new URL(path, root)));

const manifests = [...new Set(files)]
  .filter((path) =>
    /^(?:package\.json|(?:apps|packages|plugins|examples)\/[^/]+\/package\.json|plugins\/agentplay\/viewer\/package\.json)$/.test(
      path,
    ),
  )
  .map((path) => [path, JSON.parse(readFileSync(new URL(path, root), "utf8"))]);
const localNames = new Set(manifests.map(([, manifest]) => manifest.name));

const problems = [];
for (const path of new Set(files)) {
  const file = basename(path);
  if (
    /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?)$/.test(file) ||
    (file === "pnpm-lock.yaml" && dirname(path) !== ".")
  ) {
    problems.push(`${path}: use the root pnpm-lock.yaml`);
  }
}
for (const [path, manifest] of manifests) {
  for (const kind of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    for (const [name, version] of Object.entries(manifest[kind] ?? {})) {
      if (localNames.has(name) && version !== "workspace:*") {
        problems.push(`${path}: ${kind}.${name} must use workspace:*`);
      }
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
