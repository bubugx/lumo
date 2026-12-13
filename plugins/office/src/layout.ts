// All routes use the clear aisle in front of the work pods.
export function officeLayout(count) {
  const cols = Math.min(5, Math.max(2, Math.ceil(count / 2))),
    rows = Math.ceil(count / cols);
  return { cols, rows, width: Math.max(15, cols * 2.5 + 2), depth: Math.max(12, rows * 5.2 + 1) };
}
export function workstation(index: number, count: number): [number, number, number] {
  const { cols, rows } = officeLayout(count);
  return [
    ((index % cols) - (cols - 1) / 2) * 2.5,
    0,
    -(rows - 1) * 2.6 - 2 + Math.floor(index / cols) * 2.6,
  ];
}
export function characterStyle(id, index = 0) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return {
    variant: index % 6,
    fur: ["#fff0d7", "#e5c6a3", "#e8dfd1", "#f4d8c7", "#d5dfd6", "#eadcc8"][(hash + index) % 6],
    height: 0.94 + (index % 3) * 0.06,
    seed: hash % 997,
  };
}
export function sampleRoute(points, distance) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (distance <= length)
      return {
        x: a[0] + ((b[0] - a[0]) * distance) / (length || 1),
        z: a[1] + ((b[1] - a[1]) * distance) / (length || 1),
        angle: Math.atan2(b[0] - a[0], b[1] - a[1]),
      };
    distance -= length;
  }
  const p = points.at(-1);
  return { x: p[0], z: p[1], angle: Math.PI };
}
export function routeLength(points) {
  return points
    .slice(1)
    .reduce((n, p, i) => n + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
}
