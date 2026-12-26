import { t as tr } from "./locale.ts";

// A panel owns one credential context. Reopening is covered by the host's
// credential-scoped disk cache; switching nodes shares both data and requests.
export function createDesignClient(invoke) {
  const cache = new Map<any, any>();
  const sizes = new Map<any, any>();
  const batches = new Map<any, any>();
  const identity = (action, args) =>
    JSON.stringify([
      action,
      args.fileKey,
      args.version || "",
      args.ids || args.nodeId || "",
      args.format || "png",
    ]);
  function remember(key, promise) {
    cache.set(key, promise);
    promise.then(
      (value) => {
        if (cache.get(key) !== promise) return;
        sizes.set(key, value?.data?.length || JSON.stringify(value)?.length || 0);
        let bytes = [...sizes.values()].reduce((a, b) => a + b, 0);
        for (const [oldest, size] of sizes) {
          if (bytes <= 32 * 1024 * 1024 && sizes.size <= 64) break;
          cache.delete(oldest);
          sizes.delete(oldest);
          bytes -= size;
        }
      },
      () => {},
    );
    promise.catch(() => {
      if (cache.get(key) === promise) cache.delete(key);
    });
    return promise;
  }
  function render(args) {
    const batchKey = JSON.stringify([args.fileKey, args.version || "", args.format || "png"]);
    let batch = batches.get(batchKey);
    if (!batch) {
      batch = [];
      batches.set(batchKey, batch);
      queueMicrotask(async () => {
        batches.delete(batchKey);
        // Figma accepts several ids per images call. Never spend one Tier 1
        // request for each thumbnail in a page overview.
        for (let offset = 0; offset < batch.length; offset += 12) {
          const group = batch.slice(offset, offset + 12);
          try {
            const result = await invoke("renders", {
              fileKey: args.fileKey,
              version: args.version,
              format: args.format || "png",
              ids: group.map((item) => item.args.nodeId),
              force: group.some((item) => item.args.force),
            });
            for (const item of group) {
              const image = result.images?.[item.args.nodeId];
              if (image) item.resolve(image);
              else
                item.reject(
                  Error(
                    result.errors?.[item.args.nodeId] ||
                      tr(
                        "此节点无法生成预览，请选择其他画框",
                        "This node cannot be previewed. Select another frame.",
                      ),
                  ),
                );
            }
          } catch (error) {
            group.forEach((item) => item.reject(error));
          }
        }
      });
    }
    return new Promise((resolve, reject) => batch.push({ args, resolve, reject }));
  }
  return {
    request(action, args: any = {}) {
      if (!["file", "nodes", "render"].includes(action)) return invoke(action, args);
      const key = identity(action, args);
      if (!args.force && cache.has(key)) return cache.get(key);
      return remember(key, action === "render" ? render(args) : invoke(action, args));
    },
    clear() {
      cache.clear();
      sizes.clear();
    },
  };
}
