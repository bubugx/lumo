import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SchedulePrompt } from "../src/components/SchedulePrompt";

const prompt = `### 关联资料与链接

- TAPD 需求单：https://tapd.example.com/story/detail/1070146314140800919
- 设计稿：[WeDesign](https://design.example.com/task?id=design&view=preview)

第一行说明
第二行说明`;

it("renders both bare URLs and named Markdown links in task instructions", () => {
  const html = renderToStaticMarkup(createElement(SchedulePrompt, { text: prompt }));
  expect(html).toContain("<h3>关联资料与链接</h3>");
  expect(html).toContain("<ul>");
  expect(html).toContain('href="https://tapd.example.com/story/detail/1070146314140800919"');
  expect(html).toContain('href="https://design.example.com/task?id=design&amp;view=preview"');
  expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(2);
  expect(html).toContain(">WeDesign</a>");
  expect(html).toContain("第一行说明\n第二行说明");
});

it("keeps the compact card summary as text and links without headings or list blocks", () => {
  const html = renderToStaticMarkup(createElement(SchedulePrompt, { text: prompt, compact: true }));
  expect(html.match(/<a /g)).toHaveLength(2);
  expect(html).toContain("关联资料与链接");
  expect(html).not.toMatch(/<(h3|p|ul|li)>/);
});

it("keeps Markdown image references available as links without fetching images", () => {
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(SchedulePrompt, {
        compact,
        text: "![设计图](https://design.example.com/mockup.png)",
      }),
    );
    expect(html).toContain('href="https://design.example.com/mockup.png"');
    expect(html).toContain(">设计图</a>");
    expect(html).not.toContain("<img");
  }
});

it("does not turn unsafe URLs, local paths or raw HTML into active content", () => {
  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(SchedulePrompt, {
        compact,
        text: "[脚本](javascript:alert) [数据](data:text/html,hello) [本地](file:///tmp/report.md) [相对](report.md) [锚点](#details) ![图片](javascript:alert)\n\n<script>alert(1)</script>",
      }),
    );
    expect(html).not.toMatch(/<a\b|<img\b|<script\b/);
    expect(html).toContain("脚本");
    expect(html).toContain("本地");
    expect(html).toContain("&lt;script&gt;");
  }
});
