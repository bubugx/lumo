import { useEffect, useState } from "react";
import { Select } from "./Select";
import { errorText } from "../lib/bridge";
type Sheet = {
  name: string;
  columns: number;
  rows: { number: number; values: string[] }[];
  totalRows: number;
};
export default function SpreadsheetPreview({ data }: { data: Uint8Array }) {
  const [sheets, setSheets] = useState<Sheet[]>([]),
    [active, setActive] = useState("0"),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setSheets([]);
    setError("");
    void (async () => {
      const { default: ExcelJS } = await import("exceljs");
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(data as never);
      const result = workbook.worksheets.map((sheet) => {
        const rows: Sheet["rows"] = [];
        const columns = Math.min(sheet.columnCount, 100);
        for (
          let number = 1;
          number <= Math.min(sheet.rowCount, 1000);
          number++
        ) {
          const row = sheet.getRow(number);
          rows.push({
            number,
            values: Array.from({ length: columns }, (_, i) => {
              const cell = row.getCell(i + 1);
              return (
                cell.text || (cell.value === null ? "" : String(cell.value))
              );
            }),
          });
        }
        return { name: sheet.name, columns, rows, totalRows: sheet.rowCount };
      });
      if (alive) {
        setSheets(result);
        setActive("0");
      }
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [data]);
  if (error)
    return (
      <div className="tool-empty" role="alert">
        表格预览失败：{error}
      </div>
    );
  if (!sheets.length)
    return (
      <div className="tool-empty" role="status">
        正在读取工作簿…
      </div>
    );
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
        {sheets.length > 1 ? <Select
          label="工作表"
          value={active}
          options={sheets.map((s, i) => ({ value: String(i), label: s.name }))}
          onValueChange={setActive}
        /> : <strong className="spreadsheet-sheet-name">{sheet.name}</strong>}
        <span>
          {sheet.totalRows} 行 · {sheet.columns} 列
          {sheet.totalRows > 1000 ? " · 预览前 1000 行" : ""}
        </span>
      </header>
      <div className="spreadsheet-scroll">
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
            {sheet.rows.map((row) => (
              <tr key={row.number}>
                <th>{row.number}</th>
                {row.values.map((text, i) => (
                  <td key={i} title={text}>
                    {text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
