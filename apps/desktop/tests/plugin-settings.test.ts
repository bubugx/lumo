import { expect, test } from "vitest";
import { preservePluginSettings } from "../src/lib/plugin-settings";
import type { Plugin } from "../src/lib/types";

test("updates and reimports preserve user settings, fresh packages cannot enable them", () => {
  const replacement = {
    id: "lumo.skydive",
    settings: { backgroundOnly: true, allowBackgroundProcess: true },
    manifest: { version: "next" },
  } as Plugin;
  expect(preservePluginSettings(undefined, replacement).settings).toBeUndefined();
  const installed = {
    ...replacement,
    settings: {
      backgroundOnly: true,
      backgroundOnlyRevision: "user-choice",
      allowBackgroundProcess: false,
    },
  };
  expect(preservePluginSettings(installed, replacement)).toEqual({
    ...replacement,
    settings: installed.settings,
  });
  expect(
    preservePluginSettings({ ...installed, settings: { backgroundOnly: false } }, replacement)
      .settings?.backgroundOnly,
  ).toBe(false);
});
