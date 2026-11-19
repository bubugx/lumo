export function normalizeBrowserUrl(input: string): string {
  const value = input.trim();
  if (!value) throw Error("请输入网页地址");
  if (/^(?:\/|[a-z]:[\\/])/i.test(value)) {
    const path = value.replace(/\\/g, "/");
    const file = new URL("file:///");
    file.pathname = path.startsWith("/") ? path : "/" + path;
    return file.href;
  }
  if (/^file:/i.test(value)) {
    const file = new URL(value);
    if ((file.hostname && file.hostname !== "localhost") || !file.pathname || file.username || file.password) throw Error("请输入本机文件地址");
    return file.href;
  }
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
