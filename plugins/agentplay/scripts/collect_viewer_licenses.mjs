// Collect the installed runtime dependency graph, including peers. Resolve from
// each package so this works with pnpm's hoisted and isolated node layouts.
import { readFileSync, writeFileSync, readdirSync, existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../viewer");
const visited = new Set();
const sections = new Map();

function visit(directory, includeLicense = true) {
  const dir = realpathSync(directory);
  if (visited.has(dir)) return;
  visited.add(dir);
  const manifest = join(dir, "package.json");
  const meta = JSON.parse(readFileSync(manifest, "utf8"));
  // Private first-party workspace code ships with Lumo, not as a third-party dependency.
  if (includeLicense && !(meta.private && meta.name.startsWith("@lumo/"))) {
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    const fallback = resolve(root, "../scripts/licenses", meta.name.replaceAll("/", "_") + ".txt");
    if (!names.length && !existsSync(fallback))
      throw new Error(`Missing license text: ${meta.name}`);
    const license = names.length
      ? names.map((name) => readFileSync(join(dir, name), "utf8")).join("\n")
      : readFileSync(fallback, "utf8");
    sections.set(
      `${meta.name}@${meta.version}`,
      `${meta.name}@${meta.version} [${meta.license}]\n${license}`,
    );
  }
  const require = createRequire(manifest);
  const dependencies = {
    ...meta.peerDependencies,
    ...meta.optionalDependencies,
    ...meta.dependencies,
  };
  for (const name of Object.keys(dependencies).sort()) {
    const target = require.resolve
      .paths(name)
      ?.map((base) => join(base, name))
      .find((candidate) => existsSync(join(candidate, "package.json")));
    if (target) visit(target);
    else if (name in (meta.dependencies || {}) && !(name in (meta.optionalDependencies || {}))) {
      throw new Error(`Missing installed dependency: ${meta.name} → ${name}`);
    }
  }
}

visit(root, false);
writeFileSync(
  join(root, "dist/THIRD_PARTY_LICENSES.txt"),
  [...sections.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, text]) => text)
    .join("\n\n" + "=".repeat(78) + "\n\n"),
);
console.log(`Collected ${sections.size} dependency licenses`);
