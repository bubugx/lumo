import { uiText } from "@lumo/ui/locale";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Columns2, Rows2 } from "lucide-react";
import { ToolIconButton } from "@lumo/ui/tooltip";

function parsePatch(value, compact) {
  const lines = value.replace(/\n$/, "").split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@ "));
  const visibleLines =
    compact && firstHunk >= 0
      ? lines.filter(
          (line, index) => index >= firstHunk || !/^(diff --git |index |--- |\+\+\+ )/.test(line),
        )
      : lines;
  let oldLine = 0,
    newLine = 0;
  let inHunk = false;
  return visibleLines.map((line) => {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
    } else if (line.startsWith("diff --git ")) {
      inHunk = false;
    }
    const prefix = inHunk && !hunk ? line[0] : "";
    const kind =
      prefix === "+" ? "add" : prefix === "-" ? "remove" : prefix === " " ? "context" : "meta";
    const oldNumber = kind === "context" || kind === "remove" ? oldLine++ : undefined;
    const newNumber = kind === "context" || kind === "add" ? newLine++ : undefined;
    return { line, kind, oldNumber, newNumber };
  });
}

function splitRows(lines) {
  const rows: any[] = [];
  let removed: any[] = [],
    added: any[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i], right: added[i] });
    }
    removed = [];
    added = [];
  }
  for (const row of lines) {
    if (row.kind === "remove") removed.push(row);
    else if (row.kind === "add") added.push(row);
    else {
      flush();
      rows.push(row.kind === "context" ? { left: row, right: row } : { meta: row.line });
    }
  }
  flush();
  return rows;
}

function DiffCell({ row, side }: any) {
  return (
    <span className="git-patch-cell" data-kind={row?.kind ?? "blank"}>
      <span className="git-patch-number">{side === "left" ? row?.oldNumber : row?.newNumber}</span>
      <span className="git-patch-line">{row?.line}</span>
    </span>
  );
}

export function Patch({ value, truncated, compact }: any) {
  const surface = useRef<any>(null);
  const [wide, setWide] = useState(false);
  const [unified, setUnified] = useState(false);
  const lines = useMemo(() => (value ? parsePatch(value, compact) : []), [value, compact]);
  const hasValue = !!value;
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    const update = () => setWide(element.clientWidth >= 540);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasValue]);
  const split = wide && !unified;
  const rows = useMemo(() => (split ? splitRows(lines) : []), [lines, split]);
  if (!hasValue)
    return <p className="git-empty">{uiText("没有可显示的差异", "No diff to display")}</p>;
  return (
    <div className="git-patch" ref={surface}>
      {truncated && (
        <p role="status">
          {uiText("差异较长，已显示前 2 MiB", "The diff is large. Showing the first 2 MiB.")}
        </p>
      )}
      {wide && (
        <div className="git-patch-tools">
          {split && (
            <div className="git-patch-labels">
              <span>{uiText("变更前", "Before")}</span>
              <span>{uiText("变更后", "After")}</span>
            </div>
          )}
          <ToolIconButton
            className="git-icon git-quiet"
            tooltip={
              split
                ? uiText("切换为统一差异", "Switch to unified diff")
                : uiText("切换为左右对照", "Switch to side-by-side diff")
            }
            onClick={() => setUnified(split)}
          >
            {split ? (
              <Rows2 size={15} aria-hidden="true" />
            ) : (
              <Columns2 size={15} aria-hidden="true" />
            )}
          </ToolIconButton>
        </div>
      )}
      {split ? (
        <div
          className="git-patch-paired"
          role="region"
          tabIndex={0}
          aria-label={uiText("左右对照差异", "Side-by-side diff")}
        >
          {rows.map((row, index) =>
            row.meta !== undefined ? (
              <div className="git-patch-meta" data-kind="meta" key={index}>
                {row.meta}
              </div>
            ) : (
              <div className="git-patch-pair" key={index}>
                <DiffCell row={row.left} side="left" />
                <DiffCell row={row.right} side="right" />
              </div>
            ),
          )}
        </div>
      ) : (
        <pre tabIndex={0} aria-label={uiText("统一差异", "Unified diff")}>
          <code>
            {lines.map(({ line, kind, oldNumber, newNumber }, index) => (
              <span key={index} data-kind={kind} data-old={oldNumber} data-new={newNumber}>
                {line}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>
      )}
    </div>
  );
}
