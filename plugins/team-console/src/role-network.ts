import { uiText } from "@lumo/ui/locale";
const waitStates = new Set(["retrying", "checkpoint", "model_wait", "tool_wait"]);

export const relationshipLabels: Record<string, any> = {
  get assignment() {
    return uiText("派工", "Assignment");
  },
  get handoff() {
    return uiText("交接", "Handoff");
  },
  get dependency() {
    return uiText("依赖", "Dependency");
  },
};

export function roleNetwork(view, model) {
  const roles = new Map<any, any>(
    view.roles.map((role) => [
      role.id,
      {
        ...role,
        tasks: [],
        artifacts: [],
        resources: [],
        relationships: [],
      },
    ]),
  );
  const tasks = new Map<any, any>(model.tasks.map((task) => [task.id, task]));
  for (const task of model.tasks) roles.get(task.roleId)?.tasks.push(task);
  for (const artifact of view.run?.artifacts || []) {
    roles.get(artifact.roleId || tasks.get(artifact.taskId)?.roleId)?.artifacts.push(artifact);
  }
  for (const resource of view.resources || []) {
    roles.get(resource.createdByRoleId)?.resources.push(resource);
  }

  const relationships = new Map<any, any>();
  const missing = new Set();
  for (const target of model.tasks) {
    if (!roles.has(target.roleId) || target.status === "superseded") continue;
    const sources = new Map<any, any>((target.dependsOn || []).map((id) => [id, "dependency"]));
    for (const id of target.handoffFrom || []) {
      const source = tasks.get(id);
      sources.set(
        id,
        ["plan", "coordinate"].includes(source?.phase) && target.phase === "work"
          ? "assignment"
          : "handoff",
      );
    }
    for (const [id, kind] of sources) {
      const source = tasks.get(id);
      if (!source || !roles.has(source.roleId)) {
        missing.add(JSON.stringify([id, target.id]));
        continue;
      }
      if (source.roleId === target.roleId) continue;
      const key = JSON.stringify([source.roleId, target.roleId]);
      let relation = relationships.get(key);
      if (!relation) {
        relation = {
          id: key,
          from: source.roleId,
          to: target.roleId,
          kinds: new Set(),
          taskIds: new Set(),
          flowing: false,
        };
        relationships.set(key, relation);
        roles.get(source.roleId).relationships.push(relation);
        roles.get(target.roleId).relationships.push(relation);
      }
      relation.kinds.add(kind);
      relation.taskIds.add(target.id);
      if (
        source.status === "completed" &&
        target.status === "running" &&
        !waitStates.has(model.latest.get(target.id)?.health?.state)
      ) {
        relation.flowing = true;
      }
    }
  }

  for (const role of roles.values()) {
    const current = role.tasks.filter((task) => task.status !== "superseded");
    const running = current.filter((task) => task.status === "running");
    const working = running.find(
      (task) => !waitStates.has(model.latest.get(task.id)?.health?.state),
    );
    role.task =
      working ||
      running[0] ||
      current.find((task) => task.status === "error") ||
      current.find((task) => task.status === "pending") ||
      current.at(-1);
    role.status = role.task?.status || "idle";
    role.health = model.latest.get(role.task?.id)?.health?.state;
    role.working = !!working;
    role.completed = current.filter((task) => task.status === "completed").length;
    role.total = current.length;
    role.coordinator = view.run?.coordinatorId === role.id;
  }

  const nodes: any[] = [...roles.values()];
  const coordinator = nodes.find((role) => role.coordinator);
  const members = nodes.filter((role) => role !== coordinator);
  const width = 276,
    height = 150,
    stepX = 412,
    stepY = 226,
    pad = 64;
  const columns: any[] = [[], [], []];
  if (coordinator) columns[1].push(coordinator);
  for (const [index, role] of members.entries()) {
    // The role roster determines positions, even as tasks are appended or finish.
    const order = coordinator ? [0, 2] : [1, 0, 2];
    columns[order[index % order.length]].push(role);
  }
  const used = columns.filter((column) => column.length);
  const rows = Math.max(1, ...used.map((column) => column.length));
  const canvasWidth = Math.max(1, used.length) * stepX - (stepX - width) + pad * 2;
  const canvasHeight = (rows - 1) * stepY + height + pad * 2;
  used.forEach((column, index) =>
    column.forEach((role, row) => {
      Object.assign(role, {
        x: pad + index * stepX,
        y: pad + ((rows - column.length) / 2 + row) * stepY,
        width,
        height,
      });
    }),
  );
  const edges: any[] = [...relationships.values()];
  for (const edge of edges) {
    const a = roles.get(edge.from);
    const b = roles.get(edge.to);
    const forward = b.x > a.x;
    const sameColumn = a.x === b.x;
    const offset = relationships.has(JSON.stringify([edge.to, edge.from]))
      ? forward || (sameColumn && b.y > a.y)
        ? -14
        : 14
      : 0;
    const y = a.y + height / 2 + offset;
    const ey = b.y + height / 2 + offset;
    const x = sameColumn || forward ? a.x + width : a.x;
    const ex = forward ? b.x - 7 : b.x + width + 7;
    if (sameColumn) {
      const lane = x + 40 + offset;
      edge.path = `M ${x} ${y} C ${lane} ${y}, ${lane} ${ey}, ${ex} ${ey}`;
    } else if (Math.abs(b.x - a.x) > stepX) {
      const lane = y + ey <= canvasHeight ? 25 + offset : canvasHeight - 25 + offset;
      const direction = forward ? 1 : -1;
      const bend = 48 * direction;
      edge.path = `M ${x} ${y} C ${x + bend} ${y}, ${x + bend} ${lane}, ${x + bend * 2} ${lane} L ${ex - bend * 2} ${lane} C ${ex - bend} ${lane}, ${ex - bend} ${ey}, ${ex} ${ey}`;
    } else {
      const bend = (ex - x) * 0.52;
      edge.path = `M ${x} ${y} C ${x + bend} ${y}, ${ex - bend} ${ey}, ${ex} ${ey}`;
    }
    edge.source = [x, y];
    edge.target = [forward ? b.x : b.x + width, ey];
    edge.kind = edge.kinds.has("assignment")
      ? "assignment"
      : edge.kinds.has("handoff")
        ? "handoff"
        : "dependency";
  }

  return {
    roles,
    nodes,
    edges,
    missing: missing.size,
    width: canvasWidth,
    height: canvasHeight,
  };
}
