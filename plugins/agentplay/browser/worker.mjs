import { AnalysisService } from "../engine/service.mjs";
const pending = new Map();
let sequence = 0;
const service = new AnalysisService(
  (method, args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      postMessage({ bridge: true, id, method, args });
    }),
  progress => postMessage({ progress }),
);
let initialized;
onmessage = async ({ data }) => {
  if (data.bridge) {
    const p = pending.get(data.id);
    if (p) {
      pending.delete(data.id);
      data.error ? p.reject(Error(data.error)) : p.resolve(data.value);
    }
    return;
  }
  try {
    initialized ??= service.init().catch((error) => { initialized = undefined; throw error; });
    await initialized;
    const value = await service.request(data.path, data.method, data.body);
    postMessage({ id: data.id, value });
  } catch (error) {
    postMessage({ id: data.id, error: String(error.message || error) });
  }
};

postMessage({ ready: true });
