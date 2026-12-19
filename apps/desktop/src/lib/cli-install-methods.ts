export type InstallMethod = {
  id: string;
  kind: string;
  systems: string[];
  architectures: string[];
  platformArchitectures?: Record<string, string[]>;
  vendorInstall?: { systems?: string[] };
  sourceRecipe?: string;
};

export const supportsInstallMethod = (
  method: InstallMethod,
  system: string,
  architecture: string,
) =>
  method.systems.includes(system) &&
  (method.platformArchitectures?.[system] || method.architectures).includes(architecture);

/** Prefer vendor standalone distributions over system package managers/build
 * tools. Existing installations always retain their original lifecycle. */
export function preferredInstallMethod<T extends InstallMethod>(
  methods: T[],
  system: string,
  architecture: string,
  installedMethod?: string,
): T | undefined {
  const supported = methods.filter((method) => supportsInstallMethod(method, system, architecture));
  const existing = supported.find((method) => method.id === installedMethod);
  if (existing) return existing;
  const priority = (method: InstallMethod) => {
    if (method.kind === "vendor-archive") return 0;
    if (method.kind === "vendor-script") {
      // A recipe scoped to other systems has no isolated prefix here (for
      // example Qwen's Windows script can fall back to global npm). Prefer our
      // private npm runtime over that external fallback.
      if (method.vendorInstall?.systems?.length && !method.vendorInstall.systems.includes(system))
        return 5;
      const managed =
        method.vendorInstall &&
        (!method.vendorInstall.systems?.length || method.vendorInstall.systems.includes(system));
      return managed ? 1 : 3;
    }
    // Hermes owns its Python bootstrap; prefer that managed recipe over an
    // external install script. Generic source builds still require toolchains.
    if (method.kind === "source-build" && method.sourceRecipe === "hermes") return 2;
    if (method.kind === "node-package") return 4;
    if (method.kind === "source-build") return 6;
    return 5;
  };
  return supported.reduce<T | undefined>(
    (best, method) => (!best || priority(method) < priority(best) ? method : best),
    undefined,
  );
}
