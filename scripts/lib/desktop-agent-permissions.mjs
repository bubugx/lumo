import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const cancelled = () => ({ outcome: "cancelled" });
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, expected) =>
  object(value) &&
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));
const inside = (root, file) => {
  const path = relative(root, file);
  return path !== "" && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
};

/** Only resources created by this run can authorize an acceptance tool call. */
export async function createResourcePermissionPolicy({ cwd, skillFiles, mcpServer }) {
  const root = await realpath(cwd);
  const files = new Map();
  for (const file of skillFiles) {
    const path = resolve(cwd, file);
    const canonical = await realpath(path);
    if (!inside(root, canonical) || !(await lstat(path)).isFile())
      throw Error("Acceptance files must be regular files inside the temporary workspace");
    files.set(path, canonical);
    files.set(canonical, canonical);
  }
  return async (params, scope) => {
    if (
      !scope ||
      !["mcp", "skill"].includes(scope.phase) ||
      typeof scope.sessionId !== "string" ||
      !scope.sessionId ||
      params?.sessionId !== scope.sessionId
    )
      return cancelled();
    const options = params?.options;
    if (
      !Array.isArray(options) ||
      options.some(
        (item) => !object(item) || typeof item.optionId !== "string" || !item.optionId,
      ) ||
      new Set(options.map((item) => item.optionId)).size !== options.length
    )
      return cancelled();
    const once = options.filter((item) => item.kind === "allow_once");
    if (once.length !== 1) return cancelled();
    const tool = params.toolCall;
    if (!object(tool) || typeof tool.title !== "string" || !object(tool.rawInput))
      return cancelled();
    // ACP titles carry a tool identifier followed by an optional argument preview.
    // The preview, descriptions, and other free text never authorize a request.
    const name = tool.title.split(": ", 1)[0];
    const input = tool.rawInput;
    let permitted = false;
    if (scope.phase === "mcp") {
      permitted =
        tool.kind === "other" &&
        [
          `${mcpServer}__read_nonce`,
          `mcp__${mcpServer}__read_nonce`,
          `${mcpServer} / read_nonce`,
        ].includes(name) &&
        keys(input, []);
    } else if (tool.kind === "read") {
      let paths = [];
      if (name === "read_files" && keys(input, ["files"]) && Array.isArray(input.files)) {
        if (input.files.length > 0 && input.files.length <= skillFiles.length)
          paths = input.files.every((item) => keys(item, ["path"]))
            ? input.files.map((item) => item.path)
            : [];
      } else if (
        ["read_file", "read_text_file", "ReadFile"].includes(name) &&
        keys(input, ["path"])
      )
        paths = [input.path];
      else if (name === "Read" && keys(input, ["file_path"])) paths = [input.file_path];
      try {
        permitted = paths.length > 0;
        for (const file of paths) {
          // resolve() erases parent segments, but a tool may follow symlinks first.
          if (
            typeof file !== "string" ||
            !file ||
            /[\0\r\n]/.test(file) ||
            file.split(/[\\/]/).includes("..")
          ) {
            permitted = false;
            break;
          }
          const path = resolve(cwd, file);
          if (
            !files.has(path) ||
            !(await lstat(path)).isFile() ||
            (await realpath(path)) !== files.get(path)
          ) {
            permitted = false;
            break;
          }
        }
      } catch {
        permitted = false;
      }
    }
    return permitted ? { outcome: "selected", optionId: once[0].optionId } : cancelled();
  };
}
