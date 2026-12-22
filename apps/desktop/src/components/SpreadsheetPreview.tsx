import { useEffect, useRef, useState } from "react";
import { Button, ErrorState } from "@lumo/ui";
import { Select } from "./Select";
import { errorText } from "../lib/bridge";
import { parseDelimitedSpreadsheet, spreadsheetRowLimit } from "../lib/delimited-spreadsheet";
import type { SpreadsheetSheet, SpreadsheetWorkerResult } from "../lib/spreadsheet.worker";

const cellsPerPage = 5000;

export default function SpreadsheetPreview({
  data,
  delimiter,
  sheetName = "表格",
}: {
  data: Uint8Array | string;
  delimiter?: "," | "\t";
  sheetName?: string;
}) {
  const [sheets, setSheets] = useState<SpreadsheetSheet[]>(),
    [active, setActive] = useState("0"),
    [page, setPage] = useState(0),
    [error, setError] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSheets(undefined);
    setError("");
    setActive("0");
    setPage(0);
    let worker: Worker | undefined;
    try {
      if (delimiter) {
        setSheets([{ name: sheetName, ...parseDelimitedSpreadsheet(data, delimiter) }]);
        return;
      }
      if (typeof data === "string") throw Error("工作簿需要以二进制格式读取。");
      worker = new Worker(new URL("../lib/spreadsheet.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({ data: result }: MessageEvent<SpreadsheetWorkerResult>) => {
        worker?.terminate();
        if ("error" in result) setError(result.error);
        else setSheets(result.sheets);
      };
      worker.onerror = () => {
        worker?.terminate();
        setError("无法加载工作簿解析器。");
      };
      const buffer = data.slice().buffer;
      worker.postMessage(buffer, [buffer]);
    } catch (e) {
      setError(errorText(e));
    }
    return () => worker?.terminate();
  }, [data, delimiter, sheetName]);
  if (error) return <ErrorState error={error} title="无法预览表格" />;
  if (!sheets)
    return (
      <div className="tool-empty" role="status">
        正在读取表格…
      </div>
    );
  if (!sheets.length) return <div className="tool-empty">此工作簿没有工作表</div>;
  const sheet = sheets[Number(active)] || sheets[0];
  const rowsPerPage = Math.floor(cellsPerPage / Math.max(1, sheet.columns));
  const firstRow = page * rowsPerPage;
  const lastRow = Math.min(firstRow + rowsPerPage, sheet.rows.length);
  const goToPage = (page: number) => {
    setPage(page);
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  const columnName = (n: number) => {
    let text = "";
    for (n++; n; n = Math.floor((n - 1) / 26))
      text = String.fromCharCode(65 + ((n - 1) % 26)) + text;
    return text;
  };
  return (
    <section className="spreadsheet-preview" aria-label="电子表格预览">
      <header>
        {sheets.length > 1 ? (
          <Select
            label="工作表"
            value={active}
            options={sheets.map((s, i) => ({ value: String(i), label: s.name }))}
            onValueChange={(value) => {
              setActive(value);
              goToPage(0);
            }}
          />
        ) : (
          <strong className="spreadsheet-sheet-name">{sheet.name}</strong>
        )}
        <span>
          {sheet.totalRows === undefined ? `前 ${spreadsheetRowLimit} 行` : `${sheet.totalRows} 行`}
          {` · ${sheet.truncatedColumns ? "前 " : ""}${sheet.columns} 列`}
          {sheet.totalRows !== undefined && sheet.totalRows > spreadsheetRowLimit
            ? ` · 预览前 ${spreadsheetRowLimit} 行`
            : ""}
        </span>
      </header>
      {sheet.rows.length > rowsPerPage && (
        <div className="preview-pagination" role="group" aria-label="表格行分页">
          <Button disabled={page === 0} onClick={() => goToPage(page - 1)}>
            上一页
          </Button>
          <span>
            {firstRow + 1}–{lastRow} / {sheet.rows.length} 行
          </span>
          <Button disabled={lastRow === sheet.rows.length} onClick={() => goToPage(page + 1)}>
            下一页
          </Button>
        </div>
      )}
      <div className="spreadsheet-scroll" ref={scroll}>
        {!sheet.rows.length ? (
          <div className="tool-empty">此表格没有数据</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th aria-label="行号" />
                {Array.from({ length: sheet.columns }, (_, i) => (
                  <th key={i}>{columnName(i)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.slice(firstRow, lastRow).map((row, index) => (
                <tr key={firstRow + index}>
                  <th>{firstRow + index + 1}</th>
                  {Array.from({ length: sheet.columns }, (_, i) => (
                    <td key={i} title={row[i]}>
                      {row[i]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
