import { beforeEach, expect, it, vi } from "vitest";
import {
  defaultFileWorkbenchLayout,
  moveFileWorkbenchModule,
  readFileWorkbenchLayout,
  saveFileWorkbenchLayout,
} from "../src/lib/file-workbench-layout";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

it("keeps the existing layout by default and remembers every supported position", () => {
  expect(readFileWorkbenchLayout()).toEqual(defaultFileWorkbenchLayout);
  for (const files of ["left", "right"] as const) {
    for (const terminal of ["left", "right", "bottom"] as const) {
      saveFileWorkbenchLayout({ files, terminal });
      expect(readFileWorkbenchLayout()).toEqual({ files, terminal });
    }
  }
});

it("recovers invalid preferences and remains usable when storage is unavailable", () => {
  for (const value of ["null", "[]", "broken", '{"files":"bottom","terminal":"top"}']) {
    localStorage.setItem("lumo.file-viewer.layout", value);
    expect(readFileWorkbenchLayout()).toEqual(defaultFileWorkbenchLayout);
  }
  vi.stubGlobal("localStorage", {
    getItem() {
      throw Error("unavailable");
    },
    setItem() {
      throw Error("full");
    },
  });
  expect(readFileWorkbenchLayout()).toEqual(defaultFileWorkbenchLayout);
  expect(() => saveFileWorkbenchLayout({ files: "left", terminal: "right" })).not.toThrow();
});

it("moves each module independently without allowing the file tree to replace the bottom terminal slot", () => {
  const initial = { files: "right", terminal: "bottom" } as const;
  expect(moveFileWorkbenchModule(initial, "files", "left")).toEqual({
    files: "left",
    terminal: "bottom",
  });
  expect(moveFileWorkbenchModule(initial, "files", "bottom")).toBe(initial);
  expect(moveFileWorkbenchModule(initial, "terminal", "left")).toEqual({
    files: "right",
    terminal: "left",
  });
});
