import { describe, expect, it } from "vitest";
import {
  normalizePermissionMode,
  permissionPreference,
} from "../src/lib/permission-preferences";
import type { Snapshot } from "../src/lib/types";
describe("permission compatibility", () => {
  it.each(["ask", "auto", "full"])("preserves valid %s", (mode) =>
    expect(normalizePermissionMode(mode)).toBe(mode),
  );
  it.each([undefined, null, "invalid", false, {}])(
    "defaults invalid %s to auto",
    (mode) => expect(normalizePermissionMode(mode)).toBe("auto"),
  );
  it("keeps valid default before legacy active-session fallback", () => {
    const saved = {
      defaultPermissionMode: "bad",
      activeSession: "old",
      sessions: [{ id: "old", permissionMode: "ask" }],
    } as unknown as Partial<Snapshot>;
    expect(permissionPreference(saved)).toBe("ask");
    expect(
      permissionPreference({ ...saved, defaultPermissionMode: "full" }),
    ).toBe("full");
    expect(permissionPreference({})).toBe("auto");
  });
});
