import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, relative, dirname, extname, join } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const ignored = new Set([
  "node_modules",
  "target",
  "dist",
  "vendor",
  "tests",
  "scripts",
  "public",
  "assets",
  ".pytest_cache",
  "__pycache__",
]);
async function walk(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...(await walk(path)));
    else if (
      /\.(?:[cm]?js|jsx|ts|tsx)$/.test(path) &&
      !/(?:\.test\.|\.d\.ts$|\/build\.mjs$|\/vite\.config\.)/.test(path)
    )
      result.push(path);
  }
  return result;
}
const workspaces = [];
for (const group of ["apps", "packages", "plugins"])
  for (const entry of await readdir(resolve(root, group), {
    withFileTypes: true,
  })) {
    const path = resolve(root, group, entry.name);
    if (!entry.isDirectory() || !existsSync(join(path, "package.json")))
      continue;
    const manifest = JSON.parse(
      await readFile(join(path, "package.json"), "utf8"),
    );
    workspaces.push({ path, group, manifest });
  }
const viewer = resolve(root, "plugins/agentplay/viewer");
workspaces.push({
  path: viewer,
  group: "plugins",
  manifest: JSON.parse(await readFile(join(viewer, "package.json"), "utf8")),
});
const owner = (path) =>
  workspaces
    .filter((w) => path.startsWith(w.path + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0];
const byName = new Map(workspaces.map((w) => [w.manifest.name, w]));
const sources = new Map(),
  violations = [],
  edges = new Map();
for (const w of workspaces)
  for (const path of await walk(
    existsSync(join(w.path, "src")) ? join(w.path, "src") : w.path,
  )) {
    if (owner(path) !== w) continue;
    // Root plugin entries and panels are generated distributions, not architecture sources.
    if (
      w.group === "plugins" &&
      dirname(path) === w.path &&
      ["index.js"].includes(path.split("/").at(-1))
    )
      continue;
    sources.set(path, await readFile(path, "utf8"));
  }
function relativeModule(path) {
  const stem = path.replace(/\.(?:m?js|jsx)$/, "");
  return [
    path,
    ...[
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".mjs",
      "/index.ts",
      "/index.tsx",
      "/index.js",
    ].map((suffix) => path + suffix),
    ...[".ts", ".tsx"].map((suffix) => stem + suffix),
  ].find((p) => sources.has(p));
}
for (const [path, source] of sources) {
  const w = owner(path),
    unit = ts.createSourceFile(
      path,
      source,
      ts.ScriptTarget.Latest,
      true,
      extname(path) === ".tsx" ? ts.ScriptKind.TSX : undefined,
    );
  const imports = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const bindings = node.importClause?.namedBindings || node.exportClause;
        const typeOnly =
          node.isTypeOnly ||
          node.importClause?.isTypeOnly ||
          (!node.importClause?.name &&
            bindings &&
            (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((e) => e.isTypeOnly));
        imports.push({
          specifier: node.moduleSpecifier.text,
          dynamic: false,
          typeOnly,
        });
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    )
      imports.push({ specifier: node.arguments[0].text, dynamic: true });
    ts.forEachChild(node, visit);
  }
  visit(unit);
  edges.set(path, []);
  for (const { specifier, dynamic, typeOnly } of imports) {
    const imported = byName.get(
      specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : specifier.split("/")[0],
    );
    let target;
    if (specifier.startsWith("."))
      target = relativeModule(resolve(dirname(path), specifier));
    else if (specifier.startsWith("@/") && w.path === viewer)
      target = relativeModule(resolve(viewer, "src", specifier.slice(2)));
    const targetOwner = target
      ? owner(target)
      : imported ||
        (specifier.startsWith(".")
          ? owner(resolve(dirname(path), specifier))
          : undefined);
    if (targetOwner && targetOwner !== w) {
      if (
        (w.group === "packages" && targetOwner.group !== "packages") ||
        (w.group === "plugins" && targetOwner.group === "apps") ||
        (w.group === "apps" && targetOwner.group !== "packages") ||
        (w.group === "plugins" && targetOwner.group === "plugins")
      )
        violations.push({
          path: relative(root, path),
          specifier,
          reason: "跨越应用、插件或共享层边界",
        });
      if (
        imported &&
        !Object.hasOwn(
          {
            ...w.manifest.dependencies,
            ...w.manifest.devDependencies,
            ...w.manifest.peerDependencies,
          },
          imported.manifest.name,
        )
      )
        violations.push({
          path: relative(root, path),
          specifier,
          reason: "未声明工作区依赖",
        });
    }
    if (target && !dynamic && !typeOnly) edges.get(path).push(target);
  }
}
// Strongly connected components report real runtime cycles; type-only and lazy imports are excluded.
let sequence = 0;
const index = new Map(),
  low = new Map(),
  stack = [],
  active = new Set(),
  cycles = [];
function connect(path) {
  index.set(path, sequence);
  low.set(path, sequence++);
  stack.push(path);
  active.add(path);
  for (const next of edges.get(path) || []) {
    if (!index.has(next)) {
      connect(next);
      low.set(path, Math.min(low.get(path), low.get(next)));
    } else if (active.has(next))
      low.set(path, Math.min(low.get(path), index.get(next)));
  }
  if (low.get(path) === index.get(path)) {
    const component = [];
    let next;
    do {
      next = stack.pop();
      active.delete(next);
      component.push(relative(root, next));
    } while (next !== path);
    if (component.length > 1) cycles.push(component.sort());
  }
}
for (const path of sources.keys()) if (!index.has(path)) connect(path);
const report = {
  at: new Date().toISOString(),
  workspaceCount: workspaces.length,
  moduleCount: sources.size,
  violations,
  cycles,
  scope:
    "JS/TS production imports; excludes type-only and dynamic imports from cycles; Rust IPC and runtime strings require manual review",
};
await mkdir(resolve(root, "work/architecture"), { recursive: true });
await writeFile(
  resolve(root, "work/architecture/dependencies.json"),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify(report, null, 2));
if (violations.length || cycles.length) process.exitCode = 1;
