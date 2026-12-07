export const nodeWidth = 184;
export const nodeHeight = 72;
export const columnGap = 112;
const rowGap = 88;
export const maxPosition = 16000;
export const nodePorts = node => node.kind === "review" || node.askMode === "confirm" ? ["pass", "fail"] : ["next"];

export function nodePosition(point) {
  return {
    x: Math.min(maxPosition, Math.max(16, Math.round(point.x))),
    y: Math.min(maxPosition, Math.max(16, Math.round(point.y))),
  };
}

export function graphIssues(workflow) {
  const nodes = new Map(workflow.nodes.map(node => [node.id, node]));
  const reachable = new Set();
  const pending = [workflow.start];
  while (pending.length) {
    const id = pending.pop();
    if (reachable.has(id) || !nodes.has(id)) continue;
    reachable.add(id);
    const node = nodes.get(id);
    pending.push(...nodePorts(node).map(port => node[port]).filter(Boolean));
  }
  return workflow.nodes.flatMap(node => {
    const ports = nodePorts(node).filter(port => node[port] === null);
    if (!reachable.has(node.id)) return [{ node, reason: "入口无法到达" }];
    return ports.map(port => ({ node, port, reason: "输出未连接" }));
  });
}

export function arrangeNodes(workflow) {
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const columns = new Map();
  const seen = new Set();
  const queue = [[workflow.start, 0]];
  for (const [id, depth] of queue) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    const column = columns.get(depth) || [];
    column.push(byId.get(id));
    columns.set(depth, column);
    for (const port of nodePorts(byId.get(id))) {
      const target = byId.get(id)[port];
      if (target && !seen.has(target)) queue.push([target, depth + 1]);
    }
  }
  const positions = new Map();
  for (const [depth, column] of columns) {
    column.forEach((node, row) => positions.set(node.id, {
      x: 60 + depth * (nodeWidth + columnGap), y: 100 + row * (nodeHeight + rowGap),
    }));
  }
  const orphanY = 100 + Math.max(1, ...Array.from(columns.values(), column => column.length)) * (nodeHeight + rowGap);
  let orphan = 0;
  return workflow.nodes.map(node => ({
    ...node,
    ...(positions.get(node.id) || { x: 60 + orphan++ * (nodeWidth + columnGap), y: orphanY }),
  }));
}

function availablePosition(nodes, point) {
  let { x, y } = nodePosition(point);
  const overlaps = node => Math.abs(node.x - x) < nodeWidth + 24 && Math.abs(node.y - y) < nodeHeight + 36;
  while (nodes.some(overlaps)) {
    if (y + nodeHeight + rowGap <= maxPosition) y += nodeHeight + rowGap;
    else { y = 32; x = x + nodeWidth + columnGap <= maxPosition ? x + nodeWidth + columnGap : 32; }
  }
  return { x, y };
}

export function insertNode(workflow, node, placement = {}) {
  const { source, port, point } = placement;
  const from = workflow.nodes.find(item => item.id === source);
  if (!from || !nodePorts(from).includes(port)) {
    return [...workflow.nodes, { ...node, ...availablePosition(workflow.nodes, point || { x: 64, y: 104 }) }];
  }
  const target = from[port];
  const outgoing = target || "";
  const inserted = {
    ...node,
    ...availablePosition(workflow.nodes, point || { x: from.x + nodeWidth + columnGap, y: from.y }),
    ...(node.kind === "review" ? { pass: outgoing } : { next: outgoing }),
  };
  return [...workflow.nodes.map(item => item.id === source ? { ...item, [port]: node.id } : item), inserted];
}

export function removeNode(workflow, id) {
  const removed = workflow.nodes.find(node => node.id === id);
  if (!removed || workflow.nodes.length < 2) return workflow;
  const nodes = workflow.nodes.filter(node => node.id !== id).map(node => {
    const incoming = nodePorts(node).filter(port => node[port] === id);
    return incoming.length ? { ...node, ...Object.fromEntries(incoming.map(port => [port, null])) } : node;
  });
  const successor = nodePorts(removed).map(port => removed[port]).find(target => nodes.some(node => node.id === target));
  return { ...workflow, nodes, start: workflow.start === id ? successor || nodes[0].id : workflow.start };
}
