import { normalizeServer } from "@lumo/protocol";

/** The desktop, website and admin builds share the deployment's API setting. */
export function serviceAddress(): string {
  return normalizeServer(
    import.meta.env.VITE_LUMO_API ||
      (import.meta.env.DEV ? "http://127.0.0.1:4545" : "https://lumo.org.cn"),
  );
}

export function assertCurrentService(server: string): void {
  if (normalizeServer(server) !== serviceAddress())
    throw new Error("应用服务已更新，请生成新的配对码重新连接手机。");
}
