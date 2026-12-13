import { describe, expect, it } from "vitest";
import { editorThemes, monacoTheme } from "../src/lib/editor-theme";

function luminance(color: string) {
  const rgb = color
    .slice(1)
    .match(/../g)!
    .slice(0, 3)
    .map((value) => {
      const channel = parseInt(value, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a: string, b: string) {
  const values = [luminance(a), luminance(b)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
describe("Lumo editor themes", () => {
  for (const dark of [false, true])
    it(`keeps ${dark ? "dark" : "light"} syntax and chrome readable in both editors`, () => {
      const theme = dark ? editorThemes.dark : editorThemes.light;
      const colors = theme.colors;
      expect(monacoTheme(dark).colors).toEqual(colors);
      for (const token of theme.tokenColors)
        expect(
          contrast(token.settings.foreground, colors["editor.background"]),
          token.name,
        ).toBeGreaterThanOrEqual(4.5);
      for (const [foreground, background] of [
        [colors["editor.foreground"], colors["editor.background"]],
        [colors.descriptionForeground, colors["sideBar.background"]],
        [colors["input.placeholderForeground"], colors["input.background"]],
        [colors["button.foreground"], colors["button.background"]],
      ])
        expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
    });
});
