/** Generate a title without exposing parent directories or splitting surrogate pairs. */
export function knowledgeImportName(
  paths: string[],
  directory = false,
  windows = typeof navigator !== "undefined" && /^win/i.test(navigator.platform),
) {
  // A Unix picker may return a literal backslash as part of the filename.
  const path = paths[0] ?? "";
  const leaf =
    (windows ? path.replaceAll("\\", "/") : path).replace(/\/+$/, "").split("/").pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  const stem = !directory && dot > 0 ? leaf.slice(0, dot) : leaf;
  const title = (windows && /^[a-z]:$/i.test(stem) ? "" : stem.trim()) || "知识文档";
  const suffix = paths.length > 1 ? ` 等 ${paths.length} 份文档` : "";
  return (
    Array.from(title)
      .slice(0, 100 - suffix.length)
      .join("")
      .trimEnd() + suffix
  );
}
