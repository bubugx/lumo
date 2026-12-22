import { useEffect, useState } from "react";
import { ErrorState } from "@lumo/ui";
import { Select } from "./Select";
import { errorText } from "../lib/bridge";
import {
  parseDelimitedSpreadsheet,
  spreadsheetColumnLimit,
  spreadsheetRowLimit,
} from "../lib/delimited-spreadsheet";
type Sheet = {
  name: string;
  columns: number;
  rows: string[][];
  totalRows?: number;
  truncatedColumns: boolean;
};
export default function SpreadsheetPreview({
  data,
  delimiter,
  sheetName = "表格",
}: {
  data: Uint8Array | string;
  delimiter?: "," | "\t";
  sheetName?: string;
}) {
  const [sheets, setSheets] = useState<Sheet[]>(),
    [active, setActive] = useState("0"),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setSheets(undefined);
    setError("");
    setActive("0");
    void (async () => {
      if (delimiter) {
        setSheets([{ name: sheetName, ...parseDelimitedSpreadsheet(data, delimiter) }]);
        return;
      }
      const { default: ExcelJS } = await import("exceljs");
      if (!alive) return;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(data as never);
      if (!alive) return;
      const result = workbook.worksheets.map((sheet) => {
        const rows: Sheet["rows"] = [];
        const columns = Math.min(sheet.columnCount, spreadsheetColumnLimit);
        for (let number = 1; number <= Math.min(sheet.rowCount, spreadsheetRowLimit); number++) {
          const row = sheet.getRow(number);
          rows.push(
            Array.from({ length: columns }, (_, i) => {
              const cell = row.getCell(i + 1);
              return cell.text || (cell.value === null ? "" : String(cell.value));
            }),
          );
        }
        return {
          name: sheet.name,
          columns,
          rows,
          totalRows: sheet.rowCount,
          truncatedColumns: sheet.columnCount > spreadsheetColumnLimit,
        };
      });
      setSheets(result);
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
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
            onValueChange={setActive}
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
      <div className="spreadsheet-scroll">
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
              {sheet.rows.map((row, index) => (
                <tr key={index}>
                  <th>{index + 1}</th>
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
