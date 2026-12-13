import { employeeActivity, pathBetween, coordinatorId } from "./behavior.ts";
import { timelineFor } from "./model.ts";
import { routeLength, sampleRoute } from "./layout.ts";
export function eventVisits(view, index, event) {
  const id = view.roles[index].id,
    leader = coordinatorId(view);
  if (!event) return [];
  if (id === leader) {
    const person = view.roles.find((r) => r.id === event.roleId)?.name || "成员";
    if (
      event.kind === "task" &&
      event.roleId !== leader &&
      ["running", "completed"].includes(event.status)
    )
      return [
        {
          ...employeeActivity(view, index, false),
          label: event.status === "running" ? "分配任务 · " + person : "接收交付 · " + person,
          dwell: 12,
        },
        employeeActivity(view, index, false),
      ];
    return [];
  }
  const base = employeeActivity(view, index, false);
  const reception: Record<string, any> = {
    zone: "reception",
    point: [-2 + Math.floor(index / 4) * 0.85, 2.4 + (index % 4) * 0.75],
    angle: Math.atan2(-2 - Math.floor(index / 4) * 0.85, 2.05 - (index % 4) * 0.75),
    pose: "present",
  };
  if (event.kind === "mention" && (event.roleId === id || event.to?.includes(id))) {
    if (event.roleId === leader || event.to?.includes(leader))
      return [
        { ...reception, label: event.roleId === id ? "向统领者汇报" : "领取协作消息", dwell: 3 },
        base,
      ];
    return [
      {
        zone: "meeting",
        point: [0.1 + (index % 5) * 1.05, 1.05 - Math.floor(index / 5) * 0.85],
        angle: 0.1,
        pose: "talk",
        label: "讨论分析",
        dwell: 4,
      },
      base,
    ];
  }
  if (event.kind !== "task" || event.roleId !== id) return [];
  if (event.status === "running") return [{ ...reception, label: "领取任务", dwell: 2.5 }, base];
  if (event.status === "completed")
    return [{ ...reception, label: "提交交付内容", dwell: 3.5 }, base];
  return [];
}
// A visit owns its complete trip and its interaction time. Later events queue up;
// they cannot replace the destination while an employee is still walking there.
export class EmployeeJourney {
  declare index: any;
  declare count: any;
  declare base: any;
  declare point: any;
  declare action: any;
  declare queue: any;
  declare active: any;
  declare seen: any;
  declare mode: any;
  declare lastAt: any;
  declare lastEvent: any;
  declare angle: any;

  constructor(view, index) {
    this.index = index;
    this.count = view.roles.length;
    this.base = employeeActivity(view, index, false);
    this.point = [...this.base.point];
    this.action = this.base;
    this.queue = [];
    this.active = null;
    this.seen = new Set(view.historical ? [] : timelineFor(view).map((e) => e.id));
    this.mode = view.historical;
    this.lastAt = view.event?.at ?? -Infinity;
    this.lastEvent = view.event?.id;
    if (view.event) this.seen.add(view.event.id);
    if (view.historical) this.enqueue(view, view.event);
  }
  enqueue(view, event) {
    this.queue.push(...eventVisits(view, this.index, event));
  }
  observe(view) {
    this.base = employeeActivity(view, this.index, false);
    const event = view.event;
    // Seeking backwards or returning to live starts from the requested state.
    if (view.historical !== this.mode || (view.historical && event?.at < this.lastAt)) {
      this.queue = [];
      this.active = null;
      this.seen = new Set(view.historical ? [] : timelineFor(view).map((e) => e.id));
      this.mode = view.historical;
      this.action = this.base;
      this.point = [...this.base.point];
    }
    for (const next of view.historical ? (event ? [event] : []) : timelineFor(view)) {
      if (!this.seen.has(next.id)) {
        this.seen.add(next.id);
        this.enqueue(view, next);
      }
    }
    this.lastAt = event?.at ?? this.lastAt;
    this.lastEvent = event?.id;
  }
  begin(action, fromEvent) {
    const route = pathBetween(this.point, action.point, this.count);
    this.active = {
      action,
      fromEvent,
      route,
      length: routeLength(route),
      distance: 0,
      remaining: action.dwell || 0,
    };
    this.action = action;
  }
  tick(dt, { animate = true, snap = false }: any = {}) {
    if (snap) {
      this.queue = [];
      this.active = null;
      this.action = this.base;
      this.point = [...this.base.point];
      return this.state(false);
    }
    if (!animate)
      return this.state(!!this.active && this.active.distance < this.active.length - 0.001);
    if (!this.active) {
      if (this.queue.length) this.begin(this.queue.shift(), true);
      else if (
        this.actionKey(this.action) !== this.actionKey(this.base) ||
        Math.hypot(this.point[0] - this.base.point[0], this.point[1] - this.base.point[1]) > 0.01
      )
        this.begin(this.base, false);
      else this.action = this.base;
    }
    const a = this.active;
    if (!a) return this.state(false);
    if (animate) {
      const travel = Math.min(a.length - a.distance, dt * 3.1);
      a.distance += travel;
      const leftover = Math.max(0, dt - travel / 3.1);
      if (a.distance >= a.length - 0.001) a.remaining = Math.max(0, a.remaining - leftover);
    }
    const p = sampleRoute(a.route, a.distance);
    this.point = [p.x, p.z];
    this.angle = a.distance < a.length - 0.001 ? p.angle : a.action.angle;
    const walking = a.distance < a.length - 0.001;
    if (!walking && a.remaining <= 0) this.active = null;
    return this.state(walking);
  }
  actionKey(a) {
    return a.zone + ":" + a.point.join(",") + ":" + a.pose + ":" + a.label;
  }
  state(walking) {
    return {
      action: this.action,
      point: this.point,
      angle: this.angle ?? this.action.angle,
      walking,
      busy: !!this.active || this.queue.length > 0,
    };
  }
}
