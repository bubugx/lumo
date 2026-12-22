import { describe, expect, it } from "vitest";
import { parseDelimitedSpreadsheet } from "../src/lib/delimited-spreadsheet";

describe("delimited spreadsheet preview", () => {
  it("preserves BOM-prefixed Chinese text, quoted separators, multiline values and IDs", () => {
    const csv = '\uFEFF编号,项目,备注\r\n00123,"应用,端","第一行\r\n第二行 ""测试"""\r\n';
    expect(parseDelimitedSpreadsheet(csv, ",").rows).toEqual([
      ["编号", "项目", "备注"],
      ["00123", "应用,端", '第一行\r\n第二行 "测试"'],
    ]);
  });

  it("keeps blank records and fields, including when TSV rows have different lengths", () => {
    expect(parseDelimitedSpreadsheet('编号\t备注\n\n008\t"有\t备注"\t\n', "\t")).toMatchObject({
      columns: 3,
      totalRows: 3,
      rows: [["编号", "备注"], [""], ["008", "有\t备注", ""]],
    });
    expect(parseDelimitedSpreadsheet("", ",").rows).toEqual([]);
  });

  it("decodes GB18030 and BOM-marked UTF-16 exports", () => {
    const gb18030 = Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4, 0x2c, 0x31);
    const utf16 = Uint8Array.of(0xff, 0xfe, 0x2d, 0x4e, 0x09, 0x00, 0x31, 0x00);
    expect(parseDelimitedSpreadsheet(gb18030, ",").rows).toEqual([["中文", "1"]]);
    expect(parseDelimitedSpreadsheet(utf16, "\t").rows).toEqual([["中", "1"]]);
  });

  it("reports truncated rows and columns and rejects malformed quotes", () => {
    const wideRow = Array.from({ length: 105 }, () => "0").join(",");
    const csv = [wideRow, ...Array.from({ length: 1000 }, () => "1")].join("\n");
    const sheet = parseDelimitedSpreadsheet(csv, ",");
    expect(sheet.rows).toHaveLength(1000);
    expect(sheet).toMatchObject({ columns: 100, totalRows: undefined, truncatedColumns: true });
    expect(() => parseDelimitedSpreadsheet('a,b\n1,"未闭合', ",")).toThrow();
  });
});
