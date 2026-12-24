import { decodeSnapshotPage, pendingBlockPages, type SnapshotPage } from "./snapshot-pages";

export type SnapshotPart = {
  path: (string | number)[];
  estimatedBytes?: number;
  append?: boolean;
} & ({ value: unknown; page?: false } | { value: SnapshotPage; page: true });

const groupLimit = 128 * 1024;
const groupFields = 64;

function isContainer(value: object) {
  const prototype = Object.getPrototypeOf(value);
  return Array.isArray(value) || prototype === Object.prototype || prototype === null;
}

// Group small nested metadata together. Limit both bytes and inspection work
// so a deep object, accessor, or large array still goes through the staged path.
function groupSize(value: object, keys: string[]) {
  let fields = groupFields;
  let bytes = 0;
  const visit = (record: object, fieldsInRecord: string[]) => {
    fields -= fieldsInRecord.length;
    if (fields < 0 || (Array.isArray(record) && record.length > groupFields)) return false;
    bytes += 128;
    for (const key of fieldsInRecord) {
      const field = Object.getOwnPropertyDescriptor(record, key);
      if (!field || !("value" in field)) return false;
      const item = field.value;
      bytes += 32 + key.length * 2 + (typeof item === "string" ? item.length * 2 : 0);
      if (bytes > groupLimit) return false;
      if (item !== null && typeof item === "object") {
        if (!isContainer(item) || (Array.isArray(item) && item.length > fields)) return false;
        if (!visit(item, Object.keys(item))) return false;
      }
    }
    return bytes <= groupLimit;
  };
  return visit(value, keys) ? bytes : undefined;
}

/** Bound each structured clone while keeping JSON keys, array holes and UTF-16 exact. */
export function* snapshotParts(
  value: unknown,
  path: SnapshotPart["path"] = [],
  ancestors = new Set<object>(),
): Generator<SnapshotPart> {
  if (typeof value === "string" && value.length > groupLimit) {
    yield { path, value: "" };
    for (let start = 0; start < value.length; start += groupLimit)
      yield { path, value: value.slice(start, start + groupLimit), append: true };
    return;
  }
  if (value && typeof value === "object" && isContainer(value)) {
    if (ancestors.has(value)) throw Error("无法序列化循环引用的客户端状态");
    const keys = Object.keys(value);
    const estimatedBytes = groupSize(value, keys);
    if (estimatedBytes !== undefined) {
      yield { path, value, estimatedBytes };
      return;
    }
    ancestors.add(value);
    yield { path, value: Array.isArray(value) ? new Array(value.length) : {} };
    for (const key of keys) {
      const field = [...path, key];
      const history = key === "blocks" ? pendingBlockPages(value) : undefined;
      if (!history) {
        yield* snapshotParts((value as Record<string, unknown>)[key], field, ancestors);
        continue;
      }
      // A full save also keeps unopened messages compressed on the UI thread.
      yield { path: field, value: [] };
      let offset = 0;
      for (const [size, length, count] of history.pages) {
        // Cloning a subarray would copy the entire backing buffer for each page.
        const bytes = history.bytes.slice(offset, offset + size);
        yield { path: field, page: true, value: { bytes, length, count }, estimatedBytes: size };
        offset += size;
      }
    }
    ancestors.delete(value);
  } else yield { path, value };
}

export function applySnapshotPart(root: { value: unknown }, part: SnapshotPart) {
  if (!part.path.length) {
    root.value = part.append ? String(root.value) + part.value : part.value;
    return;
  }
  let target = root.value as Record<string, unknown>;
  for (const key of part.path.slice(0, -1)) target = target[key] as Record<string, unknown>;
  const key = part.path.at(-1)!;
  if (part.page) {
    (target[key] as unknown[]).push(...decodeSnapshotPage(part.value));
    return;
  }
  Object.defineProperty(target, key, {
    value: part.append ? String(target[key]) + part.value : part.value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
