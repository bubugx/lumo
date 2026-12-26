import { t as translate } from "../lib/i18n";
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
  sheetName = translate("表格", "Spreadsheet"),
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
      if (typeof data === "string")
        throw Error(
          translate(
            "工作簿需要以二进制格式读取。",
            "The workbook needs to be read in binary format.",
          ),
        );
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
        setError(translate("无法加载工作簿解析器。", "Could not load the spreadsheet viewer."));
      };
      const buffer = data.slice().buffer;
      worker.postMessage(buffer, [buffer]);
    } catch (e) {
      setError(errorText(e));
    }
    return () => worker?.terminate();
  }, [data, delimiter, sheetName]);
  if (error)
    return (
      <ErrorState error={error} title={translate("无法预览表格", "Spreadsheet Preview cannot preview the spreadsheet")} />
    );
  if (!sheets)
    return (
      <div className="tool-empty" role="status">
        {translate("正在读取表格…", "Spreadsheet Preview is reading the spreadsheet…")}
      </div>
    );
  if (!sheets.length)
    return (
      <div className="tool-empty">
        {translate("此工作簿没有工作表", "Spreadsheet Preview shows no worksheets in this workbook")}
      </div>
    );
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
    <section
      className="spreadsheet-preview"
      aria-label={translate("电子表格预览", "Spreadsheet Preview shows spreadsheet preview")}
    >
      <header>
        {sheets.length > 1 ? (
          <Select
            label={translate("工作表", "Sheet")}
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
          {sheet.totalRows === undefined
            ? translate("前 {0} 行", "Spreadsheet Preview shows {0} rows", spreadsheetRowLimit)
            : translate("{0} 行", "{0} line", sheet.totalRows)}
          {translate(
            " · {0}{1} 列",
            " Spreadsheet Preview shows {0}{1} column",
            sheet.truncatedColumns ? translate("前 ", "Front ") : "",
            sheet.columns,
          )}
          {sheet.totalRows !== undefined && sheet.totalRows > spreadsheetRowLimit
            ? translate(" · 预览前 {0} 行", " · Preview the first {0} rows", spreadsheetRowLimit)
            : ""}
        </span>
      </header>
      {sheet.rows.length > rowsPerPage && (
        <div
          className="preview-pagination"
          role="group"
          aria-label={translate("表格行分页", "Table Row Pages")}
        >
          <Button disabled={page === 0} onClick={() => goToPage(page - 1)}>
            {translate("上一页", "Previous page")}
          </Button>
          <span>
            {firstRow + 1}–{lastRow} / {sheet.rows.length}
            {translate(" 行", " Okay.")}
          </span>
          <Button disabled={lastRow === sheet.rows.length} onClick={() => goToPage(page + 1)}>
            {translate("下一页", "Next page")}
          </Button>
        </div>
      )}
      <div className="spreadsheet-scroll" ref={scroll}>
        {!sheet.rows.length ? (
          <div className="tool-empty">{translate("此表格没有数据", "Spreadsheet Preview shows no data")}</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th aria-label={translate("行号", "Line Numbers")} />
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
