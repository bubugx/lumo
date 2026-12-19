import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { snapshotBytes } from "../src/lib/snapshot-bytes";

afterEach(() => vi.unstubAllGlobals());

it("feeds gzip without a Blob and preserves Unicode on successive chunk boundaries", async () => {
  vi.stubGlobal("Blob", undefined);
  const chunk = 64 * 1024;
  // The JSON opening quote shifts the first high surrogate to chunk - 1.
  const json = JSON.stringify(
    "a".repeat(chunk - 2) + "🚀" + "界".repeat(chunk - 3) + "👩‍💻" + "\ud800",
  );
  const bytes = await snapshotBytes(json, true);
  expect(bytes.byteLength).toBeLessThan(json.length);
  expect(gunzipSync(new Uint8Array(bytes)).toString()).toBe(json);
});

it("keeps small snapshots and uncompressed archives as plain UTF-8", async () => {
  vi.stubGlobal("Blob", undefined);
  for (const value of [null, { text: "中文🙂" }, false, ""]) {
    const json = JSON.stringify(value);
    expect(new TextDecoder().decode(await snapshotBytes(json, true))).toBe(json);
  }
  const large = JSON.stringify({ text: "👩‍💻".repeat(20_000) });
  expect(new TextDecoder().decode(await snapshotBytes(large, false))).toBe(large);
  vi.stubGlobal("CompressionStream", undefined);
  expect(new TextDecoder().decode(await snapshotBytes(large, true))).toBe(large);
});

it("falls back to the original bytes when compression makes the result larger", async () => {
  vi.stubGlobal(
    "CompressionStream",
    class extends TransformStream {
      constructor() {
        super({ flush: (controller) => controller.enqueue(new Uint8Array([1])) });
      }
    },
  );
  const json = JSON.stringify("语".repeat(64 * 1024));
  expect(new TextDecoder().decode(await snapshotBytes(json, true))).toBe(json);
});
