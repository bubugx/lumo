import { getUiLocale, uiText } from "@lumo/ui/locale";
type StageRow = {
  id: string | number;
  label: string;
  detail?: string;
  start: number;
  end: number;
  open?: boolean;
  status: string;
  activityId?: string;
  planned?: boolean;
};
import React, { useState, useRef, useEffect } from "react";
import { MessageFeedback, Button, Input } from "@lumo/ui";
import { Select, shouldShowSelectSearch } from "@lumo/ui/select";
import {
  Maximize2,
  ChevronDown,
  ChevronRight,
  Folder,
  Tag,
  FileText,
  Plus,
  X,
  CalendarDays,
  ArrowRight,
  Clock3,
} from "lucide-react";
import { requirementStages, requirementStatus } from "./workflow-copy.ts";
export const formatDay = (v) =>
  v
    ? new Date(v).toLocaleDateString(getUiLocale(), {
        month: "2-digit",
        day: "2-digit",
      })
    : uiText("未排期", "Unscheduled");
export function GroupedRequirements({
  items,
  catalog,
  mode,
  onOpen,
  bound,
  customGroups = [],
  onManage,
}: any) {
  const [collapsed, collapse] = useState<any>({});
  const groups = new Map<any, any>();
  const top: any[] = [];
  if (mode === "tag")
    for (const g of customGroups) groups.set(g.name, { id: g.name, name: g.name, items: [] });
  for (const d of items) {
    const targets =
      mode === "project"
        ? (d.associations?.projectIds || []).map((id) => ({
            id,
            name:
              catalog.projects.find((p) => p.id === id)?.name ||
              uiText("已移除项目", "Removed project"),
          }))
        : (d.tags || []).map((name) => ({ id: name, name }));
    if (!targets.length) top.push(d);
    for (const t of targets) {
      if (!groups.has(t.id)) groups.set(t.id, { ...t, items: [] });
      groups.get(t.id).items.push(d);
    }
  }
  const row = (d, nested = false) => (
    <button
      key={d.id}
      className={"req-table-row" + (nested ? " nested" : "")}
      onClick={() => onOpen(d.id)}
    >
      <span className="req-table-title">
        <FileText size={15} />
        <small>{d.number}</small>
        <strong>{d.title}</strong>
        {d.id === bound && <em>{uiText("当前会话", "Current session")}</em>}
      </span>
      <span className={"status status-" + d.status}>
        <i />
        {requirementStatus(d.status, d.workflow?.states?.find((s) => s.id === d.status)?.label)}
      </span>
      <span className={"priority priority-" + d.priority}>
        {
          {
            low: uiText("低", "Low"),
            normal: uiText("普通", "Normal"),
            high: uiText("高", "High"),
            urgent: uiText("紧急", "Urgent"),
          }[d.priority]
        }
      </span>
      <span>
        {d.plannedStart || d.plannedEnd
          ? formatDay(d.plannedStart) + " – " + formatDay(d.plannedEnd)
          : uiText("未排期", "Unscheduled")}
      </span>
      <time>{formatDay(d.updatedAt)}</time>
    </button>
  );
  return (
    <div
      className="requirement-groups requirements-table"
      aria-label={uiText("需求列表", "Requirements list")}
    >
      <div className="req-table-head">
        <span>{uiText("标题", "Title")}</span>
        <span>{uiText("状态", "Status")}</span>
        <span>{uiText("优先级", "Priority")}</span>
        <span>{uiText("计划周期", "Scheduled dates")}</span>
        <span>{uiText("最近更新", "Last updated")}</span>
      </div>
      <div className="requirement-top-level">{top.map((d) => row(d))}</div>
      {[...groups.values()]
        .sort((a, b) => a.name.localeCompare(b.name, getUiLocale()))
        .map((g) => (
          <section key={g.id} className="requirement-group" aria-label={g.name}>
            <div className="group-header-row">
              <Button
                className="group-heading"
                aria-expanded={!collapsed[g.id]}
                onClick={() => collapse((v) => ({ ...v, [g.id]: !v[g.id] }))}
              >
                {collapsed[g.id] ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                {mode === "project" ? <Folder size={15} /> : <Tag size={15} />}
                <strong>{g.name}</strong>
                <span>{g.items.length}</span>
              </Button>
              {mode === "tag" && (
                <Button
                  className="group-manage"
                  aria-label={uiText("管理分组 ", "Manage group ") + g.name}
                  onClick={() => onManage(g.name)}
                >
                  {uiText("管理", "Manage")}
                </Button>
              )}
            </div>
            {!collapsed[g.id] && (
              <div className="requirement-children">
                {g.items.length ? (
                  g.items.map((d) => row(d, true))
                ) : (
                  <p className="group-empty">
                    {uiText(
                      "暂无需求，可在“管理”中添加已有需求。",
                      "No requirements. Open Manage to add existing requirements.",
                    )}
                  </p>
                )}
              </div>
            )}
          </section>
        ))}
    </div>
  );
}
export function Gantt({ items = [], document: doc, onOpen, onActivity, onExpand }: any) {
  const [scale, setScale] = useState("auto");
  const now = Date.now();
  const rows = doc
    ? stageRows(doc, now)
    : items.flatMap((d) => [
        ...(d.plannedStart
          ? [
              {
                id: d.id + "-plan",
                label: d.title,
                detail: d.number + uiText(" · 计划", " · Planned"),
                start: d.plannedStart,
                end: d.plannedEnd || d.plannedStart,
                planned: true,
                status: d.status,
                onClick: () => onOpen?.(d.id),
              },
            ]
          : []),
        ...(d.actualStart
          ? [
              {
                id: d.id + "-actual",
                label: d.title,
                detail: d.number + uiText(" · 实际活动", " · Actual activity"),
                start: d.actualStart,
                end: d.actualEnd || now,
                open: !d.actualEnd,
                status: d.status,
                onClick: () => onOpen?.(d.id),
              },
            ]
          : []),
      ]);
  const valid = rows.filter((r) => r.start);
  if (!valid.length)
    return (
      <div className="gantt-empty">
        <CalendarDays size={28} />
        <strong>{uiText("还没有可展示的时间记录", "No timeline records yet")}</strong>
        <p>
          {uiText(
            "在需求属性中设置计划周期，执行活动会按实际时间展示。",
            "Set scheduled dates in requirement properties. Activity will appear at its actual time.",
          )}
        </p>
      </div>
    );
  let start = Math.min(...valid.map((r) => r.start)),
    end = Math.max(...valid.map((r) => r.end || now));
  const duration = Math.max(end - start, 86400000);
  start -= duration * 0.05;
  end += duration * 0.05;
  const width =
    scale === "day"
      ? Math.min(4000, Math.max(640, Math.ceil((end - start) / 86400000) * 70))
      : scale === "week"
        ? Math.min(2400, Math.max(640, Math.ceil((end - start) / 604800000) * 130))
        : 0;
  const ticks = Array.from({ length: 7 }, (_, i) => start + ((end - start) * i) / 6);
  const axisTime = new Intl.DateTimeFormat(getUiLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const position = (v) => ((v - start) / (end - start)) * 100;
  return (
    <section className="gantt" aria-label={uiText("需求执行甘特图", "Requirement execution chart")}>
      <header>
        <span>
          <CalendarDays size={15} />{" "}
          {doc
            ? uiText("阶段与执行活动", "Stages and activity")
            : uiText("需求计划与活动窗口", "Requirement schedule and activity timeline")}
        </span>
        <div className="gantt-actions">
          <Select
            label={uiText("甘特图时间刻度", "Gantt timescale")}
            value={scale}
            options={[
              { value: "auto", label: uiText("适应窗口", "Fit to view") },
              { value: "day", label: uiText("按天", "Days") },
              { value: "week", label: uiText("按周", "Weeks") },
            ]}
            onValueChange={setScale}
          />
          {onExpand && (
            <Button
              aria-label={uiText("展开甘特图", "Expand Gantt chart")}
              title={uiText("展开查看甘特图", "Open expanded Gantt chart")}
              onClick={onExpand}
            >
              <Maximize2 size={15} />
            </Button>
          )}
        </div>
      </header>
      <div className="gantt-scroll">
        <div className="gantt-grid" style={{ minWidth: width + 180 }}>
          <div className="gantt-axis">
            <span>{uiText("需求 / 阶段", "Requirement / Stage")}</span>
            <div>
              {ticks.map((v, i) => (
                <time
                  key={i}
                  style={{ left: (i / 6) * 100 + "%" }}
                  title={new Date(v).toLocaleString(getUiLocale())}
                >
                  {end - start <= 86_400_000 ? axisTime.format(v) : formatDay(v)}
                </time>
              ))}
            </div>
          </div>
          {valid.map((r, i) => (
            <div key={r.id || i} className="gantt-row">
              <div title={r.label}>
                <strong>{r.label}</strong>
                <small>{r.detail}</small>
              </div>
              <div className="gantt-track" style={{ backgroundSize: "16.6667% 100%" }}>
                <button
                  className={
                    "gantt-bar " +
                    (r.planned ? "planned" : "actual") +
                    " status-" +
                    r.status +
                    (r.end === r.start ? " milestone" : "") +
                    (position(r.start) > 50 ? " label-left" : "")
                  }
                  style={{
                    left: position(r.start) + "%",
                    width:
                      r.end === r.start
                        ? "14px"
                        : Math.max(1.2, position(r.end || now) - position(r.start)) + "%",
                  }}
                  title={`${r.label}：${new Date(r.start).toLocaleString(getUiLocale())} — ${new Date(r.end || now).toLocaleString(getUiLocale())}${r.open ? uiText("（进行中）", " (in progress)") : ""}`}
                  aria-label={uiText("查看 {0} 时间记录", "View timeline record for {0}", r.label)}
                  onClick={() => {
                    r.onClick?.();
                    if (doc) onActivity?.(r.activityId);
                  }}
                >
                  <span>
                    {r.planned
                      ? uiText("计划", "Plan")
                      : r.end === r.start
                        ? r.detail || uiText("记录", "Record")
                        : r.open
                          ? uiText("进行中", "Active")
                          : uiText("实际", "Actual")}
                  </span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
      <footer>
        <span>
          <i className="legend planned" />
          {uiText("计划周期", "Scheduled dates")}
        </span>
        <span>
          <i className="legend actual" />
          {uiText("真实状态记录", "Recorded status")}
        </span>
        <small>
          {uiText(
            "点击时间条查看对应需求或执行活动；未记录的时段不推测工时。",
            "Select a bar to open its requirement or activity. Unrecorded periods have no estimated duration.",
          )}
        </small>
      </footer>
    </section>
  );
}
function stageRows(doc, now) {
  const flow = doc.workflow?.states || [];
  const terminal = flow.some((s) => s.id === doc.status && (s.terminal ?? s.id === "done"));
  const states: any[] = [
    { at: doc.createdAt, details: { to: "draft" }, id: doc.activity?.[0]?.id },
    ...(doc.activity || []).filter((a) => a.kind === "status"),
  ];
  const rows: StageRow[] = states.map((a, i) => ({
    id: a.id || i,
    label: requirementStatus(a.details.to, flow.find((s) => s.id === a.details.to)?.label),
    detail: formatDay(a.at),
    start: a.at,
    end: states[i + 1]?.at || (terminal ? doc.updatedAt : now),
    open: i === states.length - 1 && !terminal,
    status: a.details.to,
    activityId: a.id,
  }));
  if (doc.plannedStart)
    rows.unshift({
      id: "planned",
      label: uiText("需求计划", "Requirement schedule"),
      start: doc.plannedStart,
      end: doc.plannedEnd || doc.plannedStart,
      planned: true,
      status: doc.status,
    });
  for (const c of doc.comments || [])
    if (c.kind !== "discussion")
      rows.push({
        id: c.id,
        label: c.actor?.role || c.actor?.name || uiText("执行记录", "Execution records"),
        detail: {
          development: uiText("开发", "Development"),
          testing: uiText("测试", "Testing"),
          review: uiText("评审", "Review"),
          delivery: uiText("交付", "Delivery"),
        }[c.kind],
        start: c.at,
        end: c.at,
        status: doc.status,
        activityId: doc.activity.find((a) => a.details?.commentId === c.id)?.id,
      });
  return rows;
}
const dateInput = (v) => {
  if (!v) return "";
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const epoch = (v) => (v ? new Date(v + "T00:00:00").getTime() : null);
export function PropertiesForm({ doc, roles, onSave, onCancel, saving }: any) {
  const searchable = shouldShowSelectSearch(roles.length);
  const [tags, setTags] = useState((doc.tags || []).join("，")),
    [start, setStart] = useState(dateInput(doc.plannedStart)),
    [end, setEnd] = useState(dateInput(doc.plannedEnd)),
    [assignees, setAssignees] = useState(doc.assigneeIds || []),
    [roleSearch, setRoleSearch] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          tags: tags
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          plannedStart: epoch(start),
          plannedEnd: epoch(end),
          assigneeIds: assignees,
        });
      }}
    >
      <div className="modal-fields">
        <label>
          {uiText("自定义分组标签", "Custom group tags")}
          <Input
            aria-label={uiText("需求分组标签", "Requirement group tags")}
            value={tags}
            placeholder={uiText(
              "例如：本月迭代，客户反馈",
              "Example: This month's iteration, customer feedback",
            )}
            onChange={(e) => setTags(e.target.value)}
          />
          <small>
            {uiText(
              "用逗号分隔；未关联项目的需求也可以按标签管理。",
              "Separate tags with commas. Tags can group requirements without a linked project.",
            )}
          </small>
        </label>
        <div className="schedule-fields">
          <label>
            {uiText("计划开始", "Planned start")}
            <Input
              aria-label={uiText("计划开始日期", "Planned start date")}
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            {uiText("计划结束", "Planned end")}
            <Input
              aria-label={uiText("计划结束日期", "Planned end date")}
              type="date"
              min={start}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        <label>{uiText("处理角色", "Assigned roles")}</label>
        {searchable && (
          <Input
            aria-label={uiText("搜索处理角色", "Search assigned roles")}
            placeholder={uiText("搜索角色名称", "Search role names")}
            value={roleSearch}
            onChange={(e) => setRoleSearch(e.target.value)}
          />
        )}
        <div className="assignee-picker">
          {roles
            .filter(
              (r) =>
                !searchable ||
                !roleSearch ||
                r.name.toLowerCase().includes(roleSearch.toLowerCase()),
            )
            .map((r) => (
              <Button
                key={r.id}
                type="button"
                aria-pressed={assignees.includes(r.id)}
                onClick={() =>
                  setAssignees((ids) =>
                    ids.includes(r.id) ? ids.filter((id) => id !== r.id) : [...ids, r.id],
                  )
                }
              >
                {r.name}
              </Button>
            ))}
        </div>
      </div>
      <footer>
        <Button type="button" onClick={onCancel}>
          {uiText("取消", "Cancel")}
        </Button>
        <Button type="submit" className="primary" disabled={saving}>
          {uiText("保存属性", "Save properties")}
        </Button>
      </footer>
    </form>
  );
}
const defaultWorkflow = () => ({
  states: requirementStages,
  transitions: [
    { from: "draft", to: "ready" },
    { from: "ready", to: "draft" },
    { from: "ready", to: "developing" },
    { from: "developing", to: "ready" },
    { from: "developing", to: "testing" },
    { from: "testing", to: "developing" },
    { from: "testing", to: "done" },
    { from: "done", to: "developing" },
  ],
});
export function WorkflowForm({ doc, onSave, onCancel, saving }: any) {
  const [flow, setFlow] = useState(() => structuredClone(doc.workflow || defaultWorkflow()));
  const [selected, select] = useState(doc.status),
    [source, setSource] = useState<any>(null),
    [name, setName] = useState("");
  const [zoom, setZoom] = useState(0.8),
    [offset, setOffset] = useState<any>({ x: 0, y: 0 }),
    [preview, setPreview] = useState<any>(null),
    [error, setError] = useState("");
  const drag = useRef<any>(null),
    pan = useRef<any>(null),
    viewport = useRef<any>(null),
    moved = useRef(false),
    link = useRef<any>(null),
    linkDragged = useRef(false);
  const states = flow.states,
    current = states.find((s) => s.id === selected);
  const coords = Object.fromEntries(
    states.map((s, i) => [
      s.id,
      flow.layout?.[s.id] || { x: 40 + (i % 5) * 205, y: 80 + Math.floor(i / 5) * 165 },
    ]),
  );
  const width = Math.max(1100, ...Object.values(coords).map((p) => p.x + 230)),
    height = Math.max(500, ...Object.values(coords).map((p) => p.y + 180));
  function zoomAt(value: number, clientX?: number, clientY?: number) {
    const next = Math.round(Math.max(0.35, Math.min(1.6, value)) * 100) / 100;
    const rect = viewport.current.getBoundingClientRect();
    const x = clientX == null ? rect.width / 2 : clientX - rect.left,
      y = clientY == null ? rect.height / 2 : clientY - rect.top;
    setOffset((o) => ({
      x: x - ((x - o.x) * next) / zoom,
      y: y - ((y - o.y) * next) / zoom,
    }));
    setZoom(next);
  }
  useEffect(() => {
    const el = viewport.current;
    const wheel = (e) => {
      e.preventDefault();
      if (e.shiftKey) {
        setOffset((o) => ({ x: o.x - e.deltaY, y: o.y - e.deltaX }));
        return;
      }
      zoomAt(zoom * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoom]);
  function fit() {
    const values = Object.values(coords),
      minX = Math.min(...values.map((p) => p.x)),
      minY = Math.min(...values.map((p) => p.y));
    const maxX = Math.max(...values.map((p) => p.x + 160)),
      maxY = Math.max(...values.map((p) => p.y + 100));
    const rect = viewport.current.getBoundingClientRect(),
      next = Math.max(
        0.35,
        Math.min(1.2, (rect.width - 80) / (maxX - minX), (rect.height - 100) / (maxY - minY)),
      );
    setZoom(Math.round(next * 100) / 100);
    setOffset({ x: 40 - minX * next, y: 60 - minY * next });
  }
  function world(clientX, clientY) {
    const r = viewport.current.getBoundingClientRect();
    return { x: (clientX - r.left - offset.x) / zoom, y: (clientY - r.top - offset.y) / zoom };
  }
  function toggle(from, to) {
    if (from === to) return;
    setFlow((f) => ({
      ...f,
      transitions: f.transitions.some((e) => e.from === from && e.to === to)
        ? f.transitions.filter((e) => e.from !== from || e.to !== to)
        : [...f.transitions, { from, to }],
    }));
    setSource(null);
    setPreview(null);
  }
  function connect(from, to) {
    if (!to || from === to) return;
    setFlow((f) =>
      f.transitions.some((e) => e.from === from && e.to === to)
        ? f
        : { ...f, transitions: [...f.transitions, { from, to }] },
    );
    setSource(null);
    setPreview(null);
  }
  function remove(id = selected) {
    if (id === doc.status || states.length <= 2) return;
    setFlow((f) => ({
      ...f,
      states: f.states.filter((s) => s.id !== id),
      transitions: f.transitions.filter((e) => e.from !== id && e.to !== id),
      layout: Object.fromEntries(Object.entries(f.layout || {}).filter(([key]) => key !== id)),
    }));
    select(doc.status);
    setSource(null);
    setPreview(null);
  }
  function add(position?: { x: number; y: number }, from = selected) {
    if (states.length >= 20) return;
    const id = "stage_" + crypto.randomUUID().slice(0, 8),
      label = name.trim() || uiText("新阶段 ", "New stage ") + (states.length + 1);
    const r = viewport.current.getBoundingClientRect();
    const p = position || world(r.left + r.width / 2 - 64, r.top + r.height / 2 - 30);
    setFlow((f) => ({
      ...f,
      states: [...f.states, { id, label }],
      layout: { ...f.layout, [id]: p },
      transitions: from ? [...f.transitions, { from, to: id }] : f.transitions,
    }));
    select(id);
    setName("");
    setSource(null);
    setPreview(null);
  }
  function moveNode(id, p) {
    setFlow((f) => ({
      ...f,
      layout: {
        ...f.layout,
        [id]: { x: Math.max(-5000, Math.min(5000, p.x)), y: Math.max(-5000, Math.min(5000, p.y)) },
      },
    }));
  }
  function restore() {
    if (!defaultWorkflow().states.some((s) => s.id === doc.status)) {
      setError(
        uiText(
          "当前需求处于自建阶段，请先流转到默认阶段后再恢复默认流程。",
          "Move the requirement to a default stage before restoring the default workflow.",
        ),
      );
      return;
    }
    setFlow(defaultWorkflow());
    select(doc.status);
    setSource(null);
    setPreview(null);
    setError("");
    setOffset({ x: 0, y: 0 });
    setZoom(0.8);
  }
  return (
    <form
      className="workflow-designer"
      onSubmit={(e) => {
        e.preventDefault();
        if (states.some((s) => !s.label.trim()) || !flow.transitions.length) {
          setError(
            uiText(
              "请填写节点名称并至少保留一条流转关系。",
              "Name each stage and keep at least one transition.",
            ),
          );
          return;
        }
        onSave({ workflow: flow });
      }}
    >
      <div className="workflow-designer-body">
        <div className="workflow-graph-toolbar">
          <span>
            {uiText(
              "拖动空白处平移，滚轮缩放；双击空白处新增阶段，拖动节点右侧圆点连线。",
              "Drag blank space to pan and scroll to zoom. Double-click to add a stage, or drag its right handle to connect it.",
            )}
          </span>
          <Button type="button" onClick={restore}>
            {uiText("恢复默认流程", "Restore default workflow")}
          </Button>
        </div>
        <div className="workflow-designer-layout">
          <div className="workflow-canvas-column">
            <div className="workflow-canvas-surface">
              <div
                className="workflow-graph-viewport"
                ref={viewport}
                aria-label={uiText("状态流程画布", "Workflow canvas")}
                tabIndex={0}
                onDoubleClick={(e) => {
                  if (!(e.target as Element).closest("button,[role=button],.workflow-node"))
                    add(world(e.clientX, e.clientY));
                }}
                onPointerDown={(e) => {
                  if (
                    e.button !== 0 ||
                    (e.target as Element).closest("button,[role=button],.workflow-node")
                  )
                    return;
                  pan.current = { x: e.clientX, y: e.clientY, offset };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (pan.current) {
                    const p = pan.current;
                    setOffset({ x: p.offset.x + e.clientX - p.x, y: p.offset.y + e.clientY - p.y });
                  }
                }}
                onPointerUp={(e) => {
                  pan.current = null;
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => (pan.current = null)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Escape") {
                    setSource(null);
                    setPreview(null);
                  }
                  if (e.key === "Delete" || e.key === "Backspace") {
                    e.preventDefault();
                    remove();
                  }
                  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
                    e.preventDefault();
                    setOffset((o) => ({
                      x: o.x + (e.key === "ArrowLeft" ? 40 : e.key === "ArrowRight" ? -40 : 0),
                      y: o.y + (e.key === "ArrowUp" ? 40 : e.key === "ArrowDown" ? -40 : 0),
                    }));
                  }
                }}
                style={{
                  backgroundPosition: `${offset.x}px ${offset.y}px`,
                  backgroundSize: `${18 * zoom}px ${18 * zoom}px`,
                }}
              >
                <div
                  className="workflow-graph"
                  style={{
                    width,
                    height,
                    transform: `translate(${offset.x}px,${offset.y}px) scale(${zoom})`,
                  }}
                >
                  <svg
                    width={width}
                    height={height}
                    className="workflow-edges"
                    aria-label={uiText("状态流转连线", "Workflow transitions")}
                  >
                    <defs>
                      <marker
                        id="flow-arrow"
                        markerWidth="7"
                        markerHeight="7"
                        refX="6"
                        refY="3.5"
                        orient="auto"
                      >
                        <path d="M0,0 L7,3.5 L0,7" fill="currentColor" />
                      </marker>
                    </defs>
                    {flow.transitions.map((edge) => {
                      const a = coords[edge.from],
                        b = coords[edge.to];
                      if (!a || !b) return null;
                      const forward = b.x > a.x,
                        ay = a.y + (forward ? 26 : 50),
                        by = b.y + (forward ? 26 : 50),
                        x = a.x + (forward ? 160 : 0),
                        end = b.x + (forward ? 0 : 160),
                        bend = forward ? Math.max(30, (end - x) / 2) : 80;
                      const path = forward
                        ? `M${x},${ay} C${x + bend},${ay} ${end - bend},${by} ${end},${by}`
                        : `M${x},${ay} C${x - 45},${ay + bend} ${end + 45},${by + bend} ${end},${by}`;
                      return (
                        <g
                          key={edge.from + edge.to}
                          className={edge.from === selected ? "active" : ""}
                        >
                          <path d={path} markerEnd="url(#flow-arrow)" />
                          <path
                            className="workflow-edge-hit"
                            d={path}
                            tabIndex={0}
                            role="button"
                            aria-label={
                              uiText("删除流转 ", "Delete transition from ") +
                              requirementStatus(
                                edge.from,
                                states.find((s) => s.id === edge.from)?.label,
                              ) +
                              uiText(" 到 ", " to ") +
                              requirementStatus(
                                edge.to,
                                states.find((s) => s.id === edge.to)?.label,
                              )
                            }
                            onClick={() => toggle(edge.from, edge.to)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === "Delete") {
                                e.preventDefault();
                                toggle(edge.from, edge.to);
                              }
                            }}
                          />
                        </g>
                      );
                    })}
                    {source && preview && coords[source] && (
                      <path
                        className="workflow-edge-preview"
                        d={`M${coords[source].x + 160},${coords[source].y + 37} C${coords[source].x + 210},${coords[source].y + 37} ${preview.x - 50},${preview.y} ${preview.x},${preview.y}`}
                        markerEnd="url(#flow-arrow)"
                      />
                    )}
                  </svg>
                  {states.map((s) => (
                    <div
                      data-stage-id={s.id}
                      className={
                        "workflow-node " +
                        (s.id === selected ? "selected " : "") +
                        (s.terminal ? "terminal" : "")
                      }
                      style={{ left: coords[s.id].x, top: coords[s.id].y }}
                      key={s.id}
                    >
                      <button
                        type="button"
                        aria-label={uiText(
                          "选择阶段 {0}",
                          "Select stage {0}",
                          requirementStatus(s.id, s.label),
                        )}
                        aria-pressed={s.id === selected}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          moved.current = false;
                          drag.current = {
                            id: s.id,
                            ...coords[s.id],
                            clientX: e.clientX,
                            clientY: e.clientY,
                          };
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => {
                          const d = drag.current;
                          if (!d || d.id !== s.id) return;
                          const dx = (e.clientX - d.clientX) / zoom,
                            dy = (e.clientY - d.clientY) / zoom;
                          if (Math.abs(dx) + Math.abs(dy) > 4) moved.current = true;
                          if (moved.current) moveNode(s.id, { x: d.x + dx, y: d.y + dy });
                        }}
                        onPointerUp={(e) => {
                          drag.current = null;
                          if (e.currentTarget.hasPointerCapture(e.pointerId))
                            e.currentTarget.releasePointerCapture(e.pointerId);
                        }}
                        onPointerCancel={() => (drag.current = null)}
                        onKeyDown={(e) => {
                          const delta = {
                            ArrowLeft: [-20, 0],
                            ArrowRight: [20, 0],
                            ArrowUp: [0, -20],
                            ArrowDown: [0, 20],
                          }[e.key];
                          if (delta) {
                            e.preventDefault();
                            moveNode(s.id, {
                              x: coords[s.id].x + delta[0],
                              y: coords[s.id].y + delta[1],
                            });
                          } else if (e.key === "Delete") {
                            e.preventDefault();
                            remove(s.id);
                          }
                        }}
                        onClick={() => {
                          if (moved.current) return;
                          if (source && source !== s.id) connect(source, s.id);
                          select(s.id);
                        }}
                      >
                        <i />
                        <strong>
                          {s.label
                            ? requirementStatus(s.id, s.label)
                            : uiText("未命名阶段", "Untitled stage")}
                        </strong>
                        <small>
                          {s.id === doc.status
                            ? uiText("当前状态", "Current status")
                            : s.terminal
                              ? uiText("完成状态", "Completion stage")
                              : uiText("处理阶段", "Work stage")}
                        </small>
                      </button>
                      <button
                        type="button"
                        className="workflow-connect"
                        aria-label={uiText(
                          "从 {0} 添加流转",
                          "Add transition from {0}",
                          requirementStatus(s.id, s.label),
                        )}
                        aria-pressed={source === s.id}
                        title={uiText(
                          "拖动到目标节点连线，或点击后选择目标",
                          "Drag to the destination stage, or click and select it",
                        )}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          linkDragged.current = false;
                          link.current = { id: s.id, x: e.clientX, y: e.clientY, moved: false };
                          setSource(s.id);
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => {
                          const l = link.current;
                          if (!l) return;
                          if (Math.abs(e.clientX - l.x) + Math.abs(e.clientY - l.y) > 4)
                            l.moved = true;
                          if (l.moved) setPreview(world(e.clientX, e.clientY));
                        }}
                        onPointerUp={(e) => {
                          const l = link.current;
                          if (!l) return;
                          linkDragged.current = l.moved;
                          const target = e.currentTarget.ownerDocument
                            .elementFromPoint(e.clientX, e.clientY)
                            ?.closest<HTMLElement>("[data-stage-id]")?.dataset.stageId;
                          if (l.moved) {
                            if (target) connect(l.id, target);
                            else {
                              setSource(null);
                              setPreview(null);
                            }
                          }
                          link.current = null;
                          if (e.currentTarget.hasPointerCapture(e.pointerId))
                            e.currentTarget.releasePointerCapture(e.pointerId);
                        }}
                        onPointerCancel={() => {
                          link.current = null;
                          setSource(null);
                          setPreview(null);
                        }}
                        onClick={() => {
                          if (linkDragged.current) {
                            linkDragged.current = false;
                            return;
                          }
                          setSource(s.id);
                          select(s.id);
                        }}
                      >
                        →
                      </button>
                      <div className="workflow-node-actions">
                        <button
                          type="button"
                          aria-label={uiText(
                            "在 {0} 后添加节点",
                            "Add stage after {0}",
                            requirementStatus(s.id, s.label),
                          )}
                          disabled={states.length >= 20}
                          onClick={() =>
                            add({ x: coords[s.id].x + 50, y: coords[s.id].y + 145 }, s.id)
                          }
                          title={uiText("添加后续阶段", "Add next stage")}
                        >
                          <Plus size={13} />
                        </button>
                        <button
                          type="button"
                          aria-label={uiText(
                            "从画布删除阶段 {0}",
                            "Remove stage from canvas: {0}",
                            requirementStatus(s.id, s.label),
                          )}
                          disabled={s.id === doc.status || states.length <= 2}
                          onClick={() => remove(s.id)}
                          title={
                            s.id === doc.status
                              ? uiText("当前阶段不能删除", "The current stage cannot be removed")
                              : uiText("删除阶段", "Delete stage")
                          }
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="workflow-canvas-actions">
                <Button
                  type="button"
                  aria-label={uiText("在画布添加节点", "Add a stage to the canvas")}
                  disabled={states.length >= 20}
                  onClick={() => add()}
                >
                  <Plus size={14} />
                  {uiText("添加节点", "Add stage")}
                </Button>
              </div>
            </div>
            <div className="workflow-canvas-controls">
              <span>
                {source
                  ? uiText(
                      "拖动连线到目标节点，或点击目标节点",
                      "Drag to connect, or select the destination stage",
                    )
                  : uiText(
                      "点击连线删除 · 节点下方可添加或删除阶段",
                      "Click a transition to delete it. Add or remove stages below each stage.",
                    )}
              </span>
              <Button type="button" aria-label={uiText("适应画布", "Fit canvas")} onClick={fit}>
                <Maximize2 size={14} />
              </Button>
              <Button
                type="button"
                aria-label={uiText("缩小流程图", "Zoom out")}
                onClick={() => zoomAt(zoom - 0.1)}
              >
                −
              </Button>
              <span>{Math.round(zoom * 100)}%</span>
              <Button
                type="button"
                aria-label={uiText("放大流程图", "Zoom in")}
                onClick={() => zoomAt(zoom + 0.1)}
              >
                ＋
              </Button>
            </div>
          </div>
          <aside className="workflow-inspector" aria-label={uiText("阶段属性", "Stage properties")}>
            {current && (
              <>
                <h3>{uiText("阶段属性", "Stage properties")}</h3>
                <label>
                  {uiText("名称", "Name")}
                  <Input
                    aria-label={uiText("阶段名称 ", "Stage name ") + current.id}
                    value={
                      current.label ? requirementStatus(current.id, current.label) : current.label
                    }
                    maxLength={30}
                    onChange={(e) =>
                      setFlow((f) => ({
                        ...f,
                        states: f.states.map((s) =>
                          s.id === selected ? { ...s, label: e.target.value } : s,
                        ),
                      }))
                    }
                  />
                </label>
                <label className="workflow-terminal">
                  <input
                    type="checkbox"
                    className="lumo-checkbox"
                    checked={current.terminal ?? current.id === "done"}
                    onChange={(e) =>
                      setFlow((f) => ({
                        ...f,
                        states: f.states.map((s) =>
                          s.id === selected ? { ...s, terminal: e.target.checked } : s,
                        ),
                      }))
                    }
                  />
                  {uiText("设为完成状态", "Mark as a completion stage")}
                </label>
                <span className="workflow-inspector-caption">
                  {uiText("允许流转到", "Allow transitions to")}
                </span>
                <div className="workflow-targets">
                  {states
                    .filter((s) => s.id !== selected)
                    .map((t) => (
                      <Button
                        type="button"
                        key={t.id}
                        aria-pressed={flow.transitions.some(
                          (e) => e.from === selected && e.to === t.id,
                        )}
                        onClick={() => toggle(selected, t.id)}
                      >
                        {requirementStatus(t.id, t.label)}
                      </Button>
                    ))}
                </div>
                <Button
                  type="button"
                  className="workflow-delete"
                  aria-label={uiText(
                    "删除阶段 {0}",
                    "Delete stage {0}",
                    requirementStatus(current.id, current.label),
                  )}
                  disabled={current.id === doc.status || states.length <= 2}
                  onClick={() => remove()}
                >
                  {uiText("删除节点", "Delete stage")}
                </Button>
                {current.id === doc.status && (
                  <small>
                    {uiText("当前所在阶段不能删除。", "The current stage cannot be deleted.")}
                  </small>
                )}
              </>
            )}
            <div className="workflow-add">
              <Input
                aria-label={uiText("新增阶段名称", "New stage name")}
                placeholder={uiText("新增阶段名称", "New stage name")}
                maxLength={30}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                type="button"
                aria-label={uiText("添加阶段", "Add stage")}
                disabled={states.length >= 20}
                onClick={() => add()}
              >
                <Plus size={14} />
                {uiText("添加节点", "Add stage")}
              </Button>
            </div>
          </aside>
        </div>
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </div>
      <footer>
        <Button type="button" onClick={onCancel}>
          {uiText("取消", "Cancel")}
        </Button>
        <Button className="primary" type="submit" disabled={saving}>
          {saving ? uiText("保存中…", "Saving…") : uiText("保存流程", "Save workflow")}
        </Button>
      </footer>
    </form>
  );
}
