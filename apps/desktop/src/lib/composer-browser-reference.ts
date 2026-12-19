import type { BrowserReference } from "../components/Browser";

/** A browser selection travels as an attachment in either conversation scope. */
export function browserReferenceFile(data: BrowserReference): File {
  const content = `网页节点引用${data.annotation ? `\n标注：${data.annotation}` : ""}\n页面：${data.title}\nURL：${data.url}\n选择器：${data.selector}\n\n文本：\n${data.text}\n\nHTML：\n${data.html}`;
  return new File([content], `网页节点-${data.tag}.txt`, { type: "text/plain" });
}
