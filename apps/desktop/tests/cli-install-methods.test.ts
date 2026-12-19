import { describe, expect, it } from "vitest";
import catalog from "../src-tauri/resources/cli-installers.json";
import { preferredInstallMethod, supportsInstallMethod } from "../src/lib/cli-install-methods";

const methods = (id: string) => catalog.agents.find((agent) => agent.id === id)!.methods;

describe("Agent installation without a system toolchain", () => {
  it.each(["macos", "windows"])("prefers standalone distributions on %s", (system) => {
    for (const arch of ["aarch64", "x86_64"]) {
      for (const id of ["codex", "claude", "kimi"])
        expect(
          preferredInstallMethod(methods(id), system, arch)?.id,
          `${id} ${system} ${arch}`,
        ).toBe("official-installer");
      expect(preferredInstallMethod(methods("cursor"), system, arch)?.id).toBe("official-archive");
      expect(preferredInstallMethod(methods("gemini"), system, arch)?.id).toBe("managed-npm");
      expect(preferredInstallMethod(methods("hermes"), system, arch)?.id).toBe("official-source");
      expect(preferredInstallMethod(methods("qwen"), system, arch)?.id).toBe(
        system === "windows" ? "managed-npm" : "official-installer",
      );
    }
  });

  it("prefers the native Windows OMP package and respects Kiro's platform architecture", () => {
    expect(preferredInstallMethod(methods("omp"), "windows", "aarch64")?.id).toBe(
      "official-archive",
    );
    expect(preferredInstallMethod(methods("kiro"), "windows", "aarch64")).toBeUndefined();
    expect(preferredInstallMethod(methods("kiro"), "windows", "x86_64")?.id).toBe(
      "official-installer",
    );
    expect(supportsInstallMethod(methods("kiro")[1], "windows", "aarch64")).toBe(false);
  });

  it("preserves existing npm, Homebrew and WinGet installations during updates", () => {
    expect(preferredInstallMethod(methods("codex"), "macos", "aarch64", "managed-npm")?.id).toBe(
      "managed-npm",
    );
    expect(preferredInstallMethod(methods("gemini"), "macos", "aarch64", "homebrew")?.id).toBe(
      "homebrew",
    );
    expect(preferredInstallMethod(methods("claude"), "windows", "x86_64", "winget")?.id).toBe(
      "winget",
    );
  });

  it("returns no installation method for unsupported platforms", () => {
    expect(preferredInstallMethod(methods("codex"), "macos", "x86")).toBeUndefined();
    expect(preferredInstallMethod(methods("codex"), "wsl", "x86_64")).toBeUndefined();
  });
});
