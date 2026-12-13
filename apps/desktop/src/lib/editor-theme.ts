import light from "../../../../packages/design-tokens/editor-light.json";
import dark from "../../../../packages/design-tokens/editor-dark.json";
import type { editor } from "monaco-editor/esm/vs/editor/editor.api.js";

const tokens: Record<string, string[]> = {
  comment: ["comment"],
  keyword: ["keyword", "keyword.control"],
  string: ["string", "string.escape"],
  number: ["number", "number.hex", "constant"],
  type: ["type", "type.identifier"],
  function: ["function", "identifier.function"],
  tag: ["tag", "delimiter.html"],
  attribute: ["attribute.name", "attribute.value"],
  invalid: ["invalid"],
};
export const editorThemes = { light, dark };
export function monacoTheme(isDark: boolean): editor.IStandaloneThemeData {
  const source = isDark ? dark : light;
  return {
    base: isDark ? "vs-dark" : "vs",
    inherit: true,
    colors: source.colors,
    rules: source.tokenColors.flatMap((rule) =>
      (tokens[rule.name] || []).map((token) => ({
        token,
        foreground: rule.settings.foreground.slice(1),
      })),
    ),
  };
}
