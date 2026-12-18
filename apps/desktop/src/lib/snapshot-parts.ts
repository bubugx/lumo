export type SnapshotPart = { path: (string | number)[]; value: unknown; append?: boolean };

/** Bound each structured clone while keeping JSON keys, array holes and UTF-16 exact. */
export function* snapshotParts(
  value: unknown,
  path: SnapshotPart["path"] = [],
  ancestors = new Set<object>(),
): Generator<SnapshotPart> {
  if (typeof value === "string" && value.length > 128 * 1024) {
    yield { path, value: "" };
    for (let start = 0; start < value.length; start += 128 * 1024)
      yield { path, value: value.slice(start, start + 128 * 1024), append: true };
    return;
  }
  if (
    value &&
    typeof value === "object" &&
    (Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value)))
  ) {
    if (ancestors.has(value)) throw Error("无法序列化循环引用的客户端状态");
    ancestors.add(value);
    yield { path, value: Array.isArray(value) ? new Array(value.length) : {} };
    for (const key of Object.keys(value))
      yield* snapshotParts((value as Record<string, unknown>)[key], [...path, key], ancestors);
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
  Object.defineProperty(target, key, {
    value: part.append ? String(target[key]) + part.value : part.value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}
