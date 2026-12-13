import { expect, it } from "vitest";
import { normalizeBrowserUrl } from "../src/lib/browser";
it("accepts explicit local file URLs without converting them into web hosts", () => {
  expect(normalizeBrowserUrl("file:///Users/test/设计稿.html")).toBe(
    "file:///Users/test/%E8%AE%BE%E8%AE%A1%E7%A8%BF.html",
  );
  expect(() => normalizeBrowserUrl("file://remote/path/index.html")).toThrow();
  expect(normalizeBrowserUrl("localhost:5173")).toBe("http://localhost:5173/");
});

it("opens absolute non-HTML paths and preserves literal path delimiters", () => {
  expect(normalizeBrowserUrl("/Users/test/报告 #1.md")).toBe(
    "file:///Users/test/%E6%8A%A5%E5%91%8A%20%231.md",
  );
  expect(normalizeBrowserUrl("C:\\docs\\note.txt")).toBe("file:///C:/docs/note.txt");
});
