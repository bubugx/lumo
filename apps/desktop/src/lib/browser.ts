export function normalizeBrowserUrl(input: string): string {
  const value = input.trim();
  if (!value) throw Error("请输入网页地址");
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?=[:/]|$)/i.test(
    value,
  );
  const url = new URL(
    /^[a-z][a-z\d+.-]*:\/\//i.test(value)
      ? value
      : `${local ? "http" : "https"}://${value}`,
  );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  )
    throw Error("请输入有效的 HTTP(S) 地址");
  return url.href;
}
