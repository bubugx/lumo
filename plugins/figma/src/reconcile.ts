const equal = (left, right) =>
  left === right ||
  (left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object" &&
    Array.isArray(left) === Array.isArray(right) &&
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(right).every((key) => Object.hasOwn(left, key) && equal(left[key], right[key])));

// RPC snapshots are new JSON objects. Keep unchanged entries so scene caches survive saves.
export function reconcileDocument(previous, incoming) {
  if (!previous || previous.id !== incoming.id || previous === incoming) return incoming;
  const reuse = (before: any = {}, after: any = {}) =>
    Object.fromEntries(
      Object.entries(after).map(([id, value]) => [
        id,
        equal(before[id], value) ? before[id] : value,
      ]),
    );
  return {
    ...incoming,
    nodes: reuse(previous.nodes, incoming.nodes),
    assets: reuse(previous.assets, incoming.assets),
  };
}
