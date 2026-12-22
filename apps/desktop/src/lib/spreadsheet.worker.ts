import ExcelJS from "exceljs";
import { spreadsheetColumnLimit, spreadsheetRowLimit } from "./delimited-spreadsheet";

export type SpreadsheetSheet = {
  name: string;
  columns: number;
  rows: string[][];
  totalRows?: number;
  truncatedColumns: boolean;
};

export type SpreadsheetWorkerResult = { sheets: SpreadsheetSheet[] } | { error: string };

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  const respond = (result: SpreadsheetWorkerResult) => self.postMessage(result);
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(data);
    respond({
      sheets: workbook.worksheets.map((sheet) => {
        const columns = Math.min(sheet.columnCount, spreadsheetColumnLimit);
        const rows = Array.from(
          { length: Math.min(sheet.rowCount, spreadsheetRowLimit) },
          (_, i) => {
            const row = sheet.getRow(i + 1);
            return Array.from({ length: columns }, (_, j) => {
              const cell = row.getCell(j + 1);
              return cell.text || (cell.value === null ? "" : String(cell.value));
            });
          },
        );
        return {
          name: sheet.name,
          columns,
          rows,
          totalRows: sheet.rowCount,
          truncatedColumns: sheet.columnCount > spreadsheetColumnLimit,
        };
      }),
    });
  } catch (error) {
    respond({ error: error instanceof Error ? error.message : String(error) });
  }
};
