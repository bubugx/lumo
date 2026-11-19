import { afterEach, expect, it, vi } from "vitest";
import { rememberNavigation, restoreNavigation } from "../src/lib/navigation-preference";

afterEach(() => vi.unstubAllGlobals());
it("restores only existing sessions in their matching project", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => storage.set(key, value), getItem: (key: string) => storage.get(key) });
  const state = { activeSession: "old", activeWorkspace: "work", sessions: [{ id: "new", workspaceId: "work" }], workspaces: [{ id: "work" }] };
  rememberNavigation({ activeSession: "new", activeWorkspace: "work" });
  expect(restoreNavigation(state)).toEqual({ activeSession: "new", activeWorkspace: "work" });
  expect(restoreNavigation({ ...state, sessions: [] })).toBeUndefined();
  expect(restoreNavigation({ ...state, sessions: [{ id: "new", workspaceId: "other" }] })).toBeUndefined();
  expect(restoreNavigation({ ...state, workspaces: [] })).toBeUndefined();
});
it("tolerates unavailable storage", () => {
  vi.stubGlobal("localStorage", { setItem: () => { throw Error("unavailable"); }, getItem: () => { throw Error("unavailable"); } });
  expect(() => rememberNavigation({ activeSession: "", activeWorkspace: "" })).not.toThrow();
  expect(restoreNavigation({ activeSession: "", activeWorkspace: "", sessions: [], workspaces: [] })).toBeUndefined();
});
