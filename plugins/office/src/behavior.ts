import { workstation } from "./layout.ts";
import { roleState } from "./model.ts";
export function coordinatorId(view) {
  return (
    view.run?.coordinatorId ||
    view.roles.find((r) => /统领|协调者|分配者/.test(r.name || ""))?.id ||
    view.roles[0]?.id
  );
}
export function employeeActivity(view, index, mentionActive = true) {
  const role = view.roles[index],
    info = roleState(view, role.id),
    h = workstation(index, view.roles.length),
    event = view.event;
  const desk: Record<string, any> = { zone: "desk", point: [h[0], h[2] + 0.82], angle: Math.PI };
  const meeting: Record<string, any> = {
    zone: "meeting",
    point: [0.1 + (index % 5) * 1.05, 1.05 - Math.floor(index / 5) * 0.85],
    angle: 0,
  };
  if (view.run?.status === "paused" || ["paused", "error", "cancelled"].includes(info.state))
    return { ...desk, pose: "waiting", label: info.state === "error" ? "需要帮助" : "暂停工作" };
  if (role.id === coordinatorId(view))
    return {
      zone: "sofa",
      point: [-4, 4.45],
      angle: Math.PI,
      pose: "lead",
      label: info.working ? "统筹与分配任务" : "统领者 · 等待汇报",
    };
  const mentioned =
    event?.kind === "mention" && (event.roleId === role.id || event.to?.includes(role.id));
  if (mentioned && mentionActive) return { ...meeting, pose: "talk", label: "@ 交流中" };
  if (info.working) {
    if (
      ["plan", "coordinate"].includes(info.task?.phase) ||
      /讨论|分析|规划|梳理需求|需求梳理|头脑风暴/.test(info.task?.title || "")
    )
      return {
        ...meeting,
        pose: "talk",
        label: info.task.phase === "plan" ? "讨论方案" : "协调任务",
      };
    if (info.task?.phase === "deliver")
      return {
        zone: "reception",
        point: [-2.45 + (index % 3) * 0.65, 2.3],
        angle: -Math.PI / 2,
        pose: "present",
        label: "提交交付内容",
      };
    if (info.task?.phase === "review")
      return {
        zone: "board",
        point: [5.2 + (index % 2) * 0.75, 2.9 + (index % 3) * 0.42],
        angle: -0.2,
        pose: "present",
        label: info.task.phase === "review" ? "复核结果" : "交付成果",
      };
    return { ...desk, pose: "type", label: info.state === "thinking" ? "思考中" : "正在工作" };
  }
  if (info.state === "pending" || info.state === "waiting")
    return {
      ...desk,
      pose: "read",
      label: info.task?.dependsOn?.length ? "等待前置任务" : "等待分工",
    };
  if (info.state === "completed" || info.state === "complete")
    return { ...desk, pose: "rest", label: "工作完成 · 休息中" };
  return { ...desk, pose: "rest", label: "休息中" };
}
// Route work pods through their own front aisle and the open east corridor.
// Social zones connect through the clear cross aisle north of the meeting table.
export function pathBetween(start, target, count) {
  if (Math.hypot(start[0] - target[0], start[1] - target[1]) < 0.02) return [start, target];
  const points: any[] = [start],
    add = (p) => {
      if (Math.hypot(p[0] - points.at(-1)[0], p[1] - points.at(-1)[1]) > 0.01) points.push(p);
    };
  const pod = (p) => p[1] < -0.6 && p[0] < 6.3;
  const aisle = (p) => {
    let nearest = -0.35,
      distance = Infinity;
    for (let i = 0; i < count; i++) {
      const h = workstation(i, count),
        a = h[2] + 1.65,
        d = Math.abs(p[1] - a);
      if (d < distance) {
        nearest = a;
        distance = d;
      }
    }
    return nearest;
  };
  if (start[1] > 3.7 && start[0] < -3) {
    add([-2.1, start[1]]);
    add([-2.1, 0.5]);
  }
  if (pod(start)) {
    let exitX = start[0];
    for (let i = 0; i < count; i++) {
      const h = workstation(i, count);
      if (Math.abs(start[0] - h[0]) < 0.6 && Math.abs(start[1] - h[2] - 0.82) < 0.2) {
        exitX = h[0] + 0.7;
        break;
      }
    }
    add([exitX, start[1]]);
    add([exitX, aisle(start)]);
    add([6.7, aisle(start)]);
  } else {
    add([start[0], 0.5]);
    add([6.7, 0.5]);
  }
  if (pod(target)) {
    add([6.7, aisle(target)]);
    add([target[0] + 0.7, aisle(target)]);
    add([target[0] + 0.7, target[1]]);
  } else {
    add([6.7, 0.5]);
    add([target[0], 0.5]);
  }
  if (target[1] > 3.7 && target[0] < -3) {
    add([-2.1, 0.5]);
    add([-2.1, target[1]]);
  }
  add(target);
  return points;
}
