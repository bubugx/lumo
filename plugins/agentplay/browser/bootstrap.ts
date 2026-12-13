import { gzipSync } from "fflate";
import { withDeadline } from "./deadline.ts";
// All analysis executes in this isolated worker; only permissioned RPC crosses
// the host boundary. No local server, subprocess, or downloaded runtime.
export function install(
  workerSource,
  assets: any = {},
  { requestTimeoutMs = 20000, bridgeTimeoutMs = 15000 }: any = {},
) {
  const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  const worker = new Worker(url);
  let sequence = 0;
  let failure;
  const pending = new Map<any, any>();
  let progressTimer;
  worker.onmessage = async ({ data }) => {
    if (data.ready) {
      URL.revokeObjectURL(url);
      return;
    }
    if (data.progress) {
      if (!progressTimer)
        progressTimer = setTimeout(() => {
          progressTimer = undefined;
          window.dispatchEvent(new Event("lumo:analysis-progress"));
        }, 100);
      return;
    }
    if (data.bridge) {
      try {
        worker.postMessage({
          bridge: true,
          id: data.id,
          value: await withDeadline(
            window.lumo.invoke(data.method, data.args),
            bridgeTimeoutMs,
            "客户端数据读取超时，请重试",
          ),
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
      if (data.error) p.reject(Error(data.error));
      else p.resolve(data.value);
    }
  };
  worker.onerror = () => {
    failure = Error("分析引擎加载失败，请重新打开插件");
    for (const p of pending.values()) p.reject(Error("分析引擎加载失败，请重新打开插件"));
    pending.clear();
  };
  worker.onmessageerror = () => worker.onerror(new ErrorEvent("error"));
  const request = (path, method, body, signal) =>
    new Promise<any>((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++sequence;
      let timer: ReturnType<typeof setTimeout> | undefined = undefined;
      const finish = (callback, value) => {
        clearTimeout(timer);
        pending.delete(id);
        signal?.removeEventListener("abort", abort);
        callback(value);
      };
      const abort = () => finish(reject, new DOMException("操作已取消", "AbortError"));
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, {
        resolve: (value) => finish(resolve, value),
        reject: (error) => finish(reject, error),
      });
      timer = setTimeout(
        () => finish(reject, Error("分析请求超时，请重新加载统计；配置操作请先核对结果")),
        requestTimeoutMs,
      );
      worker.postMessage({ id, path, method, body });
    });
  window.fetch = async (input, options: any = {}) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = raw.startsWith("/") ? raw : new URL(raw, document.baseURI).pathname;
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
        new URL(path, "https://plugin.invalid").searchParams.get("format") === "gzip"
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
      return new Response(JSON.stringify({ error: error.message, code: "analysis_error" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
  };
}
