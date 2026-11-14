import { gzipSync } from "fflate";
// All analysis executes in this isolated worker; only permissioned RPC crosses
// the host boundary. No local server, subprocess, or downloaded runtime.
export function install(workerSource, assets = {}) {
  const url = URL.createObjectURL(
    new Blob([workerSource], { type: "text/javascript" }),
  );
  const worker = new Worker(url);
  let sequence = 0;
  let failure;
  const pending = new Map();
  worker.onmessage = async ({ data }) => {
    if (data.ready) {
      URL.revokeObjectURL(url);
      return;
    }
    if (data.bridge) {
      try {
        worker.postMessage({
          bridge: true,
          id: data.id,
          value: await window.lumo.invoke(data.method, data.args),
        });
      } catch (e) {
        worker.postMessage({
          bridge: true,
          id: data.id,
          error: String(e.message || e),
        });
      }
      return;
    }
    const p = pending.get(data.id);
    if (p) {
      pending.delete(data.id);
      data.error ? p.reject(Error(data.error)) : p.resolve(data.value);
    }
  };
  worker.onerror = () => {
    failure = Error("分析引擎加载失败，请重新打开插件");
    for (const p of pending.values())
      p.reject(Error("分析引擎加载失败，请重新打开插件"));
    pending.clear();
  };
  const request = (path, method, body, signal) =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++sequence;
      const abort = () => {
        pending.delete(id);
        reject(new DOMException("操作已取消", "AbortError"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", abort);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      worker.postMessage({ id, path, method, body });
    });
  window.fetch = async (input, options = {}) => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const path = raw.startsWith("/")
      ? raw
      : new URL(raw, document.baseURI).pathname;
    const asset = assets[path];
    if (asset !== undefined)
      return new Response(JSON.stringify(asset), {
        headers: { "content-type": "application/json" },
      });
    if (!path.startsWith("/api/")) throw Error("插件不允许发起外部网络请求");
    try {
      const value = await request(
        path,
        options.method || "GET",
        options.body ? JSON.parse(options.body) : {},
        options.signal,
      );
      if (path.startsWith("/api/prompt-image?"))
        return new Response(
          Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)),
          { headers: { "content-type": value.mediaType } },
        );
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      if (
        path.startsWith("/api/lumo/export") &&
        new URL(path, "https://plugin.invalid").searchParams.get("format") ===
          "gzip"
      ) {
        return new Response(gzipSync(bytes), {
          headers: { "content-type": "application/gzip" },
        });
      }
      return new Response(bytes, {
        headers: { "content-type": "application/json" },
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      return new Response(
        JSON.stringify({ error: error.message, code: "analysis_error" }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
  };
}
