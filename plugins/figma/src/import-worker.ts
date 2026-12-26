import { importFile } from "./formats.ts";
import { uuidFallback } from "./document.ts";
import { setWorkerLocale } from "./locale.ts";
if (typeof crypto.randomUUID !== "function")
  Object.defineProperty(crypto, "randomUUID", { value: uuidFallback });
self.onmessage = async ({ data }) => {
  setWorkerLocale(data.locale);
  try {
    self.postMessage({ document: await importFile(data.file) });
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
