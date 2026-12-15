import { fromByteArray, toByteArray } from "base64-js";
export interface Pairing {
  server: string;
  room: string;
  token: string;
  key: string;
}
export const encode64 = (bytes: Uint8Array): string => fromByteArray(bytes);
export const decode64 = (text: string): Uint8Array => toByteArray(text);
export function normalizeServer(input: string): string {
  const u = new URL(input.trim());
  if (
    u.protocol !== "https:" &&
    !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
  )
    throw new Error("服务地址需要 HTTPS，本机开发可用 HTTP");
  if (u.username || u.password || u.search || u.hash) throw new Error("服务地址格式不正确");
  return u.origin;
}
