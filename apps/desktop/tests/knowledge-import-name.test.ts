import { expect, it } from "vitest";
import { knowledgeImportName } from "../src/lib/knowledge-import-name";

it.each([
  ["D:\\docs\\report.v2.pdf", "report.v2"],
  ["\\\\server\\docs/项目总结.md", "项目总结"],
  ["/home/docs.v2/notes.txt", "notes"],
  ["/home/docs.v2/README", "README"],
  ["/home/.notes", ".notes"],
])("derives a title from %s", (path, expected) => {
  expect(knowledgeImportName([path], false, !path.startsWith("/"))).toBe(expected);
});

it("treats backslashes as literal characters on Unix, including trailing ones", () => {
  expect(knowledgeImportName(["/tmp/Team\\Research.md"], false, false)).toBe("Team\\Research");
  expect(knowledgeImportName(["/tmp/notes.v2\\"], true, false)).toBe("notes.v2\\");
  expect(knowledgeImportName(["/tmp/C:"], true, false)).toBe("C:");
  expect(knowledgeImportName(["C:/Team\\Research.md"], false, true)).toBe("Research");
});

it("preserves dotted directory names and handles roots", () => {
  expect(knowledgeImportName(["C:\\docs.v2\\"], true, true)).toBe("docs.v2");
  expect(knowledgeImportName(["C:\\"], true, true)).toBe("知识文档");
  expect(knowledgeImportName(["/"], true)).toBe("知识文档");
});

it("keeps the document count inside the native 100-character limit", () => {
  const suffix = " 等 2 份文档";
  expect(knowledgeImportName(["C:\\docs\\intro.md", "more.md"], false, true)).toBe(
    "intro" + suffix,
  );
  const title = knowledgeImportName(["📚".repeat(110) + ".pdf", "more.md"]);
  expect(title).toBe("📚".repeat(100 - suffix.length) + suffix);
});
