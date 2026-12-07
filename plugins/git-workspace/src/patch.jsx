export function Patch({ value, truncated, compact }) {
  if (!value) return <p className="git-empty">没有可显示的差异</p>;
  const lines = value.replace(/\n$/, "").split("\n");
  const firstHunk = lines.findIndex(line => line.startsWith("@@ "));
  const visibleLines = compact && firstHunk >= 0
    ? lines.filter((line, index) => index >= firstHunk || !/^(diff --git |index |--- |\+\+\+ )/.test(line))
    : lines;
  let oldLine = 0, newLine = 0;
  let inHunk = false;
  return <div className="git-patch">
    {truncated && <p role="status">差异较长，已显示前 2 MiB</p>}
    <pre tabIndex={0} aria-label="统一差异"><code>{visibleLines.map((line, index) => {
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        inHunk = true;
      } else if (line.startsWith("diff --git ")) {
        inHunk = false;
      }
      const prefix = inHunk && !hunk ? line[0] : "";
      const kind = prefix === "+" ? "add" : prefix === "-" ? "remove" : prefix === " " ? "context" : "meta";
      const oldNumber = kind === "context" || kind === "remove" ? oldLine++ : undefined;
      const newNumber = kind === "context" || kind === "add" ? newLine++ : undefined;
      return <span key={index} data-kind={kind} data-old={oldNumber} data-new={newNumber}>{line}{"\n"}</span>;
    })}</code></pre>
  </div>;
}
