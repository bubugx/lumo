import { importFile } from "./formats.js";
import { uuidFallback } from "./document.js";
if (typeof crypto.randomUUID !== "function")
  Object.defineProperty(crypto, "randomUUID", { value: uuidFallback });
self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ document: await importFile(data.file) });
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  }
};
