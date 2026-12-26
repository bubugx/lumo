import { uiText as t } from "@lumo/ui/locale";
export const nodeWidth = 184;
export const nodeHeight = 72;
export const columnGap = 112;
const rowGap = 88;
export const maxPosition = 16000;
export function nodePorts(node) {
  if (node.askMode === "choice") return node.choices.map((option) => "choice:" + option.id);
  return node.kind === "review" || node.askMode === "confirm" ? ["pass", "fail"] : ["next"];
}

export function portTargets(node, port) {
  if (port.startsWith("choice:"))
    return [node.choices.find((option) => "choice:" + option.id === port).next];
  return node.routes?.[port] ?? [node[port]];
}

export function connectPort(node, port: string, target: string, previous?: string) {
  if (port.startsWith("choice:")) {
    return {
      ...node,
      choices: node.choices.map((option) =>
        "choice:" + option.id === port ? { ...option, next: target } : option,
      ),
    };
  }
  const current = portTargets(node, port);
  let targets;
  if (target === null) targets = current.filter((value) => value !== previous);
  else if (target === "") targets = [""];
  else if (previous !== undefined)
    targets = current.map((value) => (value === previous ? target : value));
  else targets = [...current.filter(Boolean), target];
  const values: any[] = [...new Set(targets)];
  const routes: Record<string, any> = { ...node.routes };
  if (values.length > 1) routes[port] = values;
  else delete routes[port];
  return {
    ...node,
    [port]: values[0] ?? null,
    routes: Object.keys(routes).length ? routes : undefined,
  };
}

export function nodePosition(point) {
  return {
    x: Math.min(maxPosition, Math.max(-maxPosition, Math.round(point.x))),
    y: Math.min(maxPosition, Math.max(-maxPosition, Math.round(point.y))),
  };
}

export function graphIssues(workflow) {
  const nodes = new Map<any, any>(workflow.nodes.map((node) => [node.id, node]));
  const reachable = new Set();
  const pending: any[] = [workflow.start];
  while (pending.length) {
    const id = pending.pop();
    if (reachable.has(id) || !nodes.has(id)) continue;
    reachable.add(id);
    const node = nodes.get(id);
    pending.push(
      ...nodePorts(node)
        .flatMap((port) => portTargets(node, port))
        .filter(Boolean),
    );
  }
  return workflow.nodes.flatMap((node) => {
    const ports = nodePorts(node).filter((port) => portTargets(node, port).includes(null));
    if (!reachable.has(node.id))
      return [{ node, reason: t("入口无法到达", "Unreachable from the start node") }];
    return ports.map((port) => ({ node, port, reason: t("输出未连接", "Output is disconnected") }));
  });
}

export function arrangeNodes(workflow) {
  const byId = new Map<any, any>(workflow.nodes.map((node) => [node.id, node]));
  const columns = new Map<any, any>();
  const seen = new Set();
  const queue: any[] = [[workflow.start, 0]];
  for (const [id, depth] of queue) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    const column = columns.get(depth) || [];
    column.push(byId.get(id));
    columns.set(depth, column);
    for (const port of nodePorts(byId.get(id))) {
      for (const target of portTargets(byId.get(id), port))
        if (target && !seen.has(target)) queue.push([target, depth + 1]);
    }
  }
  const positions = new Map<any, any>();
  for (const [depth, column] of columns) {
    column.forEach((node, row) =>
      positions.set(node.id, {
        x: 60 + depth * (nodeWidth + columnGap),
        y: 100 + row * (nodeHeight + rowGap),
      }),
    );
  }
  const orphanY =
    100 +
    Math.max(1, ...Array.from(columns.values(), (column) => column.length)) * (nodeHeight + rowGap);
  let orphan = 0;
  return workflow.nodes.map((node) => ({
    ...node,
    ...(positions.get(node.id) || { x: 60 + orphan++ * (nodeWidth + columnGap), y: orphanY }),
  }));
}

function availablePosition(nodes, point) {
  let { x, y } = nodePosition(point);
  const overlaps = (node) =>
    Math.abs(node.x - x) < nodeWidth + 24 && Math.abs(node.y - y) < nodeHeight + 36;
  while (nodes.some(overlaps)) {
    if (y + nodeHeight + rowGap <= maxPosition) y += nodeHeight + rowGap;
    else {
      y = 32;
      x = x + nodeWidth + columnGap <= maxPosition ? x + nodeWidth + columnGap : 32;
    }
  }
  return { x, y };
}

export function insertNode(workflow, node, placement: any = {}) {
  const { source, port, point, previous } = placement;
  const from = workflow.nodes.find((item) => item.id === source);
  if (!from || !nodePorts(from).includes(port)) {
    return [
      ...workflow.nodes,
      { ...node, ...availablePosition(workflow.nodes, point || { x: 64, y: 104 }) },
    ];
  }
  const outgoing = previous || "";
  const inserted: Record<string, any> = {
    ...node,
    ...availablePosition(workflow.nodes, point || { x: from.x + nodeWidth + columnGap, y: from.y }),
    ...(node.kind === "review" ? { pass: outgoing } : { next: outgoing }),
  };
  return [
    ...workflow.nodes.map((item) =>
      item.id === source ? connectPort(item, port, node.id, previous) : item,
    ),
    inserted,
  ];
}

export function removeNode(workflow, id) {
  const removed = workflow.nodes.find((node) => node.id === id);
  if (!removed || workflow.nodes.length < 2) return workflow;
  const nodes = workflow.nodes
    .filter((node) => node.id !== id)
    .map((node) =>
      nodePorts(node).reduce(
        (current, port) =>
          portTargets(current, port).includes(id) ? connectPort(current, port, null, id) : current,
        node,
      ),
    );
  const successor = nodePorts(removed)
    .flatMap((port) => portTargets(removed, port))
    .find((target) => nodes.some((node) => node.id === target));
  return {
    ...workflow,
    nodes,
    start: workflow.start === id ? successor || nodes[0].id : workflow.start,
  };
}
