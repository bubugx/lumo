import { parse } from "csv-parse/browser/esm/sync";

export const spreadsheetRowLimit = 1000;
export const spreadsheetColumnLimit = 100;

function decode(data: Uint8Array) {
  if (data[0] === 0xff && data[1] === 0xfe)
    return new TextDecoder("utf-16le", { fatal: true }).decode(data);
  if (data[0] === 0xfe && data[1] === 0xff)
    return new TextDecoder("utf-16be", { fatal: true }).decode(data);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(data);
  }
}

export function parseDelimitedSpreadsheet(data: string | Uint8Array, delimiter: "," | "\t") {
  const text = typeof data === "string" ? data : decode(data);
  const records: string[][] = parse(text, {
    bom: true,
    delimiter,
    record_delimiter: ["\r\n", "\n", "\r"],
    relax_column_count: true,
    to: spreadsheetRowLimit + 1,
    on_record: (row: string[]) => row.slice(0, spreadsheetColumnLimit + 1),
  });
  const rows = records.slice(0, spreadsheetRowLimit);
  const columns = rows.reduce((count, row) => Math.max(count, row.length), 0);
  return {
    columns: Math.min(columns, spreadsheetColumnLimit),
    rows,
    totalRows: records.length > spreadsheetRowLimit ? undefined : rows.length,
    truncatedColumns: columns > spreadsheetColumnLimit,
  };
}
