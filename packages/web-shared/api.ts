const configured = import.meta.env?.VITE_LUMO_API;
// Browser deployments use their own origin so adding a domain also preserves
// same-site authentication cookies. Development may still target another port.
export const API =
  configured === "same-origin"
    ? ""
    : (configured || (import.meta.env?.PROD ? "" : "http://127.0.0.1:4545")).replace(/\/$/, "");
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
export async function api(path: string, options: RequestInit = {}): Promise<any> {
  let response;
  try {
    response = await fetch(API + path, {
      credentials: "include",
      ...options,
      headers: {
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        "X-Lumo-Client": "web",
        ...options.headers,
      },
    });
  } catch {
    throw new ApiError("无法连接服务，请检查网络后重试。", 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error || "请求失败，请稍后重试。", response.status);
  return data;
}
