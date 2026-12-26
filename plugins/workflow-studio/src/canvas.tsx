import { uiText as t } from "@lumo/ui/locale";
import { useEffect, useRef, useState } from "react";
import { Button } from "@lumo/ui";
import {
  Focus,
  Hand,
  Link2,
  Map as MapIcon,
  Minus,
  MousePointer2,
  Play,
  Plus,
  Trash2,
  Workflow,
} from "lucide-react";
import { askModes, endTypes, nodeType, portLabel } from "./model";
import {
  nodeHeight as height,
  nodeWidth as width,
  nodePorts,
  nodePosition,
  portTargets,
} from "./graph";

const offsets: Record<string, any> = { next: 0, pass: -15, fail: 15 };
function portOffset(node, port) {
  if (!port.startsWith("choice:")) return offsets[port];
  const ports = nodePorts(node);
  return (ports.indexOf(port) - (ports.length - 1) / 2) * 16;
}
const zoomMin = 0.2;
const zoomMax = 1.6;

function linkPath(from, to, kind) {
  const x = from.x + width;
  const y = from.y + height / 2 + portOffset(from, kind);
  if (to.x > x + 24) {
    const target = to.x - 8;
    const end = to.y + height / 2;
    const mid = (x + target) / 2;
    return {
      d: `M ${x} ${y} C ${mid} ${y} ${mid} ${end} ${target} ${end}`,
      x: mid,
      y: (y + end) / 2,
      endX: target,
      endY: end,
    };
  }
  const end = to.x + width / 2;
  const bottom = Math.max(from.y, to.y) + height + (kind === "fail" ? 51 : 39);
  const side = end < x ? 1 : -1;
  return {
    d: `M ${x} ${y} C ${x + 42} ${y} ${x + 42} ${bottom} ${x} ${bottom} H ${end + 16 * side} Q ${end} ${bottom} ${end} ${bottom - 17} V ${to.y + height + 5}`,
    x: (x + end) / 2,
    y: bottom,
    endX: end,
    endY: to.y + height + 5,
  };
}

function edgeDescription(edge) {
  return `${edge.node.name || t("未命名节点", "Untitled node")} · ${portLabel(edge.node, edge.port)} → ${edge.target.name || t("未命名节点", "Untitled node")}`;
}

export function Canvas({
  workflow,
  generated,
  selected,
  onSelect,
  onPosition,
  onConnect,
  onAdd,
  onDelete,
  onArrange,
  focusRequest,
  toolbar,
  status,
  palette,
}: any) {
  const view = useRef<any>(null);
  const drawing = useRef<any>(null);
  const gesture = useRef<any>(null);
  const ignoreClick = useRef(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<any>({ x: 0, y: 0 });
  const [showMap, setShowMap] = useState(false);
  const [frame, setFrame] = useState<any>({ x: 0, y: 0, width: 0, height: 0 });
  const [hand, setHand] = useState(false);
  const [spaceDown, setSpace] = useState(false);
  const [moving, setMoving] = useState<any>(null);
  const [connection, setConnection] = useState<any>(null);
  const [cursor, setCursor] = useState<any>(null);
  const [edgePick, setEdgePick] = useState<any>(null);
  const [edgeHover, setEdgeHover] = useState<any>(null);
  const nodes = workflow.nodes.map((node) =>
    node.id === moving?.id ? { ...node, ...moving } : node,
  );
  const positioned = new Map<any, any>(nodes.map((node) => [node.id, node]));
  const left = Math.min(0, ...nodes.map((node) => node.x - 32));
  const top = Math.min(0, ...nodes.map((node) => node.y - 32));
  const right = Math.max(...nodes.map((node) => node.x + width));
  const bottom = Math.max(...nodes.map((node) => node.y + height));
  const first = positioned.get(workflow.start);
  const terminals: Record<string, any> = {
    finish: { ...endTypes.finish, x: right + 108, y: first?.y ?? 100 },
    stop: { ...endTypes.stop, x: right + 108, y: (first?.y ?? 100) + 126 },
  };
  const canvasWidth = terminals.finish.x + width + 56;
  const canvasHeight = Math.max(385, bottom + 145, terminals.stop.y + height + 48);
  const edges = nodes.flatMap((node) =>
    nodePorts(node).flatMap((port) =>
      portTargets(node, port).flatMap((value) => {
        const target =
          value === "" ? terminals[port === "fail" ? "stop" : "finish"] : positioned.get(value);
        return target
          ? [
              {
                key: JSON.stringify([node.id, port, value]),
                node,
                port,
                target,
                value,
                ...linkPath(node, target, port),
              },
            ]
          : [];
      }),
    ),
  );
  const edge = edges.find((item) => item.key === edgePick);
  const activeNode = positioned.get(selected);
  const panMode = hand || spaceDown;
  const source = connection && positioned.get(connection.id);

  useEffect(() => {
    if (!showMap) return;
    const viewport = view.current;
    const update = () => {
      const next: Record<string, any> = {
        x: -pan.x / zoom,
        y: -pan.y / zoom,
        width: viewport.clientWidth / zoom,
        height: viewport.clientHeight / zoom,
      };
      setFrame((current) =>
        current.x === next.x &&
        current.y === next.y &&
        current.width === next.width &&
        current.height === next.height
          ? current
          : next,
      );
    };
    const resize = new ResizeObserver(update);
    resize.observe(viewport);
    update();
    return () => resize.disconnect();
  }, [showMap, zoom, pan]);

  function jumpMap(event) {
    if (!event.detail) {
      fit();
      return;
    }
    const map = event.currentTarget.querySelector("svg");
    const transform = map.getScreenCTM();
    if (!transform) return;
    const target = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    const viewport = view.current;
    setPan({
      x: viewport.clientWidth / 2 - target.x * zoom,
      y: viewport.clientHeight / 2 - target.y * zoom,
    });
    viewport.focus();
  }

  function clearConnection() {
    setConnection(null);
    setCursor(null);
  }

  function wire(id, port, target, previous) {
    clearConnection();
    if (
      !target ||
      (target === "stop" && port !== "fail") ||
      (target === "finish" && port === "fail")
    )
      return;
    const value = target === "stop" || target === "finish" ? "" : target;
    setEdgePick(JSON.stringify([id, port, value]));
    onSelect("");
    onConnect(id, port, value, previous);
  }

  useEffect(() => {
    const release = (event) => {
      if (event.code === "Space") setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", blur);
    };
  }, []);

  function point(event) {
    const area = drawing.current.getBoundingClientRect();
    return { x: (event.clientX - area.left) / zoom, y: (event.clientY - area.top) / zoom };
  }

  function startGesture(event, action) {
    ignoreClick.current = false;
    gesture.current = { ...action, at: point(event), pointerId: event.pointerId, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function startPan(event) {
    if (gesture.current) return;
    const empty = !(event.target as Element).closest("[data-target], .edge-hit, .edge-overlay");
    if (event.button !== 1 && !(event.button === 0 && (panMode || (empty && !connection)))) return;
    event.preventDefault();
    event.stopPropagation();
    view.current.focus({ preventScroll: true });
    startGesture(event, { pan, clientX: event.clientX, clientY: event.clientY });
  }

  function moveGesture(event) {
    const state = gesture.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (state.pan) {
      const dx = event.clientX - state.clientX,
        dy = event.clientY - state.clientY;
      if (!state.moved && Math.hypot(dx, dy) < 4) return;
      state.moved = true;
      setPan({ x: state.pan.x + dx, y: state.pan.y + dy });
      return;
    }
    const next = point(event);
    const dx = next.x - state.at.x;
    const dy = next.y - state.at.y;
    if (!state.moved && Math.hypot(dx, dy) * zoom < 5) return;
    state.moved = true;
    if (state.port) setCursor(next);
    else {
      state.position = {
        id: state.node.id,
        ...nodePosition({ x: state.node.x + dx, y: state.node.y + dy }),
      };
      setMoving(state.position);
    }
  }

  function finishGesture(event, cancelled = false) {
    const state = gesture.current;
    if (!state || state.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (cancelled) {
      clearConnection();
      setMoving(null);
      return;
    }
    if (!state.moved) return;
    ignoreClick.current = true;
    setTimeout(() => {
      ignoreClick.current = false;
    }, 0);
    if (state.port) {
      const hovered = document.elementFromPoint(event.clientX, event.clientY);
      const target = hovered?.closest<HTMLElement>("[data-target]")?.dataset.target;
      if (target) wire(state.node.id, state.port, target, state.previous);
      else {
        clearConnection();
        if (
          state.reconnect ||
          !hovered?.closest(".viewport") ||
          hovered.closest(".edge-hit, .edge-overlay")
        )
          return;
        onAdd({
          source: state.node.id,
          port: state.port,
          point: point(event),
          at: { x: event.clientX, y: event.clientY },
        });
      }
    } else if (state.position) {
      onPosition(state.node.id, state.position.x, state.position.y);
      setMoving(null);
    }
  }

  function zoomAt(value: number, anchor?: { x: number; y: number }) {
    const next = Math.max(zoomMin, Math.min(zoomMax, value));
    const viewport = view.current;
    const x0 = anchor?.x ?? viewport.clientWidth / 2;
    const y0 = anchor?.y ?? viewport.clientHeight / 2;
    setZoom(next);
    setPan((current) => ({
      x: x0 + ((current.x - x0) * next) / zoom,
      y: y0 + ((current.y - y0) * next) / zoom,
    }));
  }

  useEffect(() => {
    const viewport = view.current;
    const onWheel = (event) => {
      event.preventDefault();
      if (!event.ctrlKey && !event.metaKey) {
        const factor =
          event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
        setPan((current) => ({
          x: current.x - (event.shiftKey ? event.deltaY || event.deltaX : event.deltaX) * factor,
          y: current.y - (event.shiftKey ? 0 : event.deltaY * factor),
        }));
        return;
      }
      const bounds = viewport.getBoundingClientRect();
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
      zoomAt(zoom * Math.exp(-delta * 0.002), {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [zoom]);

  function fit() {
    const scale = Math.max(
      zoomMin,
      Math.min(
        1,
        (view.current.clientWidth - 16) / (canvasWidth - left),
        (view.current.clientHeight - 16) / (canvasHeight - top),
      ),
    );
    setZoom(scale);
    setPan({ x: -left * scale, y: -top * scale });
  }

  useEffect(() => {
    if (generated) fit();
  }, [generated]);

  useEffect(() => {
    if (!focusRequest) return;
    const node = workflow.nodes.find((item) => item.id === focusRequest.id);
    if (!node) return;
    const viewport = view.current;
    setPan({
      x: viewport.clientWidth / 2 - (node.x + width / 2) * zoom,
      y: viewport.clientHeight / 2 - (node.y + height / 2) * zoom,
    });
    viewport.querySelector(`[data-node="${CSS.escape(node.id)}"]`)?.focus({ preventScroll: true });
  }, [focusRequest]);

  function pickEdge(item) {
    if (panMode || connection || ignoreClick.current) return;
    setEdgePick(item.key);
    onSelect("");
  }

  function removeEdge(item) {
    onConnect(item.node.id, item.port, null, item.value);
    setEdgePick(null);
    setEdgeHover(null);
    view.current.focus();
  }

  function reconnect(event, item) {
    if (event.button !== 0) return;
    setEdgePick(item.key);
    setConnection({ id: item.node.id, port: item.port, previous: item.value });
    setCursor(null);
    startGesture(event, {
      node: item.node,
      port: item.port,
      previous: item.value,
      reconnect: true,
    });
  }

  function removeSelection() {
    if (edge) removeEdge(edge);
    else if (activeNode && workflow.nodes.length > 1) {
      onDelete(activeNode.id);
      view.current.focus();
    }
  }

  function canvasKey(event) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") {
      clearConnection();
      setEdgePick(null);
    } else if (event.code === "Space" && event.target === view.current) {
      setSpace(true);
      event.preventDefault();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeSelection();
    }
  }

  return (
    <>
      <div className="graph-toolbar" aria-label={t("画布操作", "Canvas actions")}>
        {toolbar}
        <span className="tool-divider" aria-hidden="true" />
        <div className="tool-group mode-picker" aria-label={t("画布工具", "Canvas tools")}>
          <Button
            type="button"
            className="icon-button"
            aria-label={t("选择模式", "Select")}
            title={t("选择模式", "Select")}
            aria-pressed={!hand}
            onClick={() => setHand(false)}
          >
            <MousePointer2 size={16} />
          </Button>
          <Button
            type="button"
            className="icon-button"
            aria-label={t("平移画布", "Pan canvas")}
            title={t("平移画布（也可按空格）", "Pan canvas (Space)")}
            aria-pressed={hand}
            onClick={() => {
              clearConnection();
              setHand(true);
            }}
          >
            <Hand size={16} />
          </Button>
          <Button
            type="button"
            className="icon-button"
            aria-label={t("自动排列", "Auto layout")}
            title={t("自动排列", "Auto layout")}
            onClick={onArrange}
          >
            <Workflow size={16} />
          </Button>
        </div>
        {status}
        {palette}
      </div>

      <div
        ref={view}
        className={`viewport ${panMode ? "pan-mode" : ""}`}
        tabIndex={0}
        aria-label={t("流程画布", "Workflow canvas")}
        style={{ backgroundPosition: `${pan.x}px ${pan.y}px` }}
        onPointerDownCapture={startPan}
        onPointerMove={moveGesture}
        onPointerUp={(event) => finishGesture(event)}
        onPointerCancel={(event) => finishGesture(event, true)}
        onLostPointerCapture={(event) => finishGesture(event, true)}
        onKeyDown={canvasKey}
        onDoubleClick={(event) => {
          if (
            !panMode &&
            !(event.target as Element).closest("[data-target], .edge-hit, .edge-overlay")
          ) {
            onAdd({ point: point(event), at: { x: event.clientX, y: event.clientY } });
          }
        }}
        onClick={(event) => {
          if (
            !(event.target as Element).closest("[data-target], .edge-hit, .edge-overlay") &&
            !ignoreClick.current &&
            !panMode
          ) {
            clearConnection();
            setEdgePick(null);
            onSelect("");
          }
        }}
      >
        <div className="canvas-space">
          <div
            ref={drawing}
            className={`canvas ${source ? "connecting" : ""}`}
            style={{
              width: canvasWidth,
              height: canvasHeight,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            <svg className="edges" aria-hidden="true">
              <defs>
                {Object.entries({
                  next: "var(--edge)",
                  pass: "var(--passed)",
                  fail: "var(--failed)",
                  selected: "var(--link-selected)",
                }).map(([port, color]) => (
                  <marker
                    key={port}
                    id={"arrow-" + port}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M0 0 10 5 0 10Z" fill={color} />
                  </marker>
                ))}
              </defs>
              {edges.map((item, index) => (
                <g
                  key={item.key}
                  className={`edge-group ${edge?.key === item.key ? "selected" : ""}`}
                  style={
                    generated
                      ? { animationDelay: Math.min(index * 45, 650) + 140 + "ms" }
                      : undefined
                  }
                >
                  <path
                    className="edge-hit"
                    d={item.d}
                    data-edge={item.key}
                    onPointerEnter={() => setEdgeHover(item.key)}
                    onPointerLeave={(event) => {
                      if (
                        (event.relatedTarget as Element)?.closest?.<HTMLElement>(".edge-overlay")
                          ?.dataset.edgeOverlay !== item.key
                      )
                        setEdgeHover((current) => (current === item.key ? null : current));
                    }}
                    onClick={() => pickEdge(item)}
                  />
                  <path
                    className={`edge ${item.port}`}
                    d={item.d}
                    aria-hidden="true"
                    markerEnd={`url(#arrow-${edge?.key === item.key ? "selected" : item.port.startsWith("choice:") ? "next" : item.port})`}
                  />
                  {(item.port !== "next" || item.node.kind === "ask") && (
                    <g
                      className={`edge-caption ${item.port}`}
                      transform={`translate(${item.x} ${item.y - 18})`}
                    >
                      <rect x="-25" y="-8" width="50" height="18" rx="5" />
                      <text textAnchor="middle" dy="5">
                        {item.port.startsWith("choice:") &&
                        portLabel(item.node, item.port).length > 4
                          ? portLabel(item.node, item.port).slice(0, 3) + "…"
                          : portLabel(item.node, item.port)}
                      </text>
                    </g>
                  )}
                </g>
              ))}
              {source && cursor && (
                <path
                  className="edge preview"
                  aria-hidden="true"
                  d={`M ${source.x + width} ${source.y + height / 2 + portOffset(source, connection.port)} L ${cursor.x} ${cursor.y}`}
                />
              )}
            </svg>
            {edges.map((item) => {
              const selected = edge?.key === item.key;
              const visible = (edgeHover ?? edge?.key) === item.key;
              const label = edgeDescription(item);
              return (
                <div
                  key={item.key}
                  className={`edge-overlay ${visible ? "visible" : ""}`}
                  data-edge-overlay={item.key}
                  onPointerEnter={() => setEdgeHover(item.key)}
                  onPointerLeave={() =>
                    setEdgeHover((current) => (current === item.key ? null : current))
                  }
                >
                  <Button
                    type="button"
                    className="edge-control"
                    data-edge-control={item.key}
                    aria-label={label}
                    aria-pressed={selected}
                    title={label}
                    style={{ left: item.x, top: item.y }}
                    onFocus={() => pickEdge(item)}
                    onClick={() => pickEdge(item)}
                  >
                    <Link2 size={13} aria-hidden="true" />
                  </Button>
                  {visible && !source && (
                    <div className="edge-actions" style={{ left: item.x, top: item.y }}>
                      {!(item.port === "fail" && item.value === "") && (
                        <Button
                          type="button"
                          className="icon-button"
                          aria-label={t("在线上插入节点", "Insert node on connection")}
                          title={t("在线上插入节点", "Insert node on connection")}
                          onClick={(event) => {
                            pickEdge(item);
                            const bounds = event.currentTarget.getBoundingClientRect();
                            onAdd({
                              source: item.node.id,
                              port: item.port,
                              previous: item.value,
                              at: { x: bounds.left, y: bounds.bottom + 3 },
                            });
                          }}
                        >
                          <Plus size={15} aria-hidden="true" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        className="icon-button danger-action"
                        aria-label={t("删除连线", "Delete connection")}
                        title={t("删除连线", "Delete connection")}
                        onClick={() => removeEdge(item)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                  {visible && (
                    <Button
                      type="button"
                      className="edge-end"
                      title={t("拖动端点更改目标", "Drag the endpoint to change the target")}
                      aria-label={t("更改连线目标", "Change connection target")}
                      style={{ left: item.endX, top: item.endY }}
                      onPointerDown={(event) => reconnect(event, item)}
                      onClick={(event) => {
                        if (event.detail === 0)
                          setConnection({
                            id: item.node.id,
                            port: item.port,
                            previous: item.value,
                          });
                      }}
                    >
                      <span aria-hidden="true" />
                    </Button>
                  )}
                </div>
              );
            })}
            {nodes.map((node, index) => {
              const { icon: Icon, label } = nodeType(node.kind);
              const start = node.id === workflow.start;
              const mode =
                node.kind === "ask"
                  ? askModes.find((item) => item.id === node.askMode)?.name
                  : label;
              return (
                <div
                  className={`canvas-card kind-${node.kind}`}
                  key={node.id}
                  data-target={node.id}
                  style={{
                    left: node.x,
                    top: node.y,
                    ...(generated ? { animationDelay: Math.min(index * 45, 650) + "ms" } : {}),
                  }}
                >
                  {start && (
                    <span className="entry-mark">
                      <Play size={11} aria-hidden="true" />
                      {t("入口", "Start")}
                    </span>
                  )}
                  <span className="input-port" aria-hidden="true" />
                  <Button
                    type="button"
                    className="node"
                    data-node={node.id}
                    title={node.name || t("未命名节点", "Untitled node")}
                    aria-pressed={selected === node.id}
                    onFocus={() => {
                      if (!connection) {
                        setEdgePick(null);
                        onSelect(node.id, false);
                      }
                    }}
                    onClick={() => {
                      if (ignoreClick.current) return;
                      if (source) wire(source.id, connection.port, node.id, connection.previous);
                      else {
                        setEdgePick(null);
                        onSelect(node.id);
                      }
                    }}
                    onPointerDown={(event) => {
                      if (event.button === 0 && !connection) startGesture(event, { node });
                    }}
                    onKeyDown={(event) => {
                      const delta = {
                        ArrowLeft: [-16, 0],
                        ArrowRight: [16, 0],
                        ArrowUp: [0, -16],
                        ArrowDown: [0, 16],
                      }[event.key];
                      if (!delta) return;
                      event.preventDefault();
                      const next = nodePosition({ x: node.x + delta[0], y: node.y + delta[1] });
                      onPosition(node.id, next.x, next.y);
                    }}
                  >
                    <span className={`node-icon ${node.kind}`}>
                      <Icon size={16} aria-hidden="true" />
                    </span>
                    <span className="node-copy">
                      <strong>{node.name || t("未命名节点", "Untitled node")}</strong>
                      <small>
                        {mode}
                        {node.outputKey && (
                          <>
                            {" "}
                            <span aria-hidden="true">·</span> <code>{node.outputKey}</code>
                          </>
                        )}
                      </small>
                    </span>
                  </Button>
                  {workflow.nodes.length > 1 && (
                    <Button
                      type="button"
                      className="icon-button node-remove danger-action"
                      aria-label={t("删除节点「{0}」", "Delete node “{0}”", node.name)}
                      title={t("删除节点", "Delete node")}
                      onClick={() => {
                        onDelete(node.id);
                        view.current.focus();
                      }}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </Button>
                  )}
                  {nodePorts(node).map((port) => (
                    <Button
                      type="button"
                      key={port}
                      className={`port ${port} ${portTargets(node, port).includes(null) ? "disconnected" : ""}`}
                      style={
                        port.startsWith("choice:")
                          ? { top: height / 2 + portOffset(node, port) }
                          : undefined
                      }
                      aria-label={
                        node.name + " · " + portLabel(node, port) + t("连线", " connector")
                      }
                      title={
                        portLabel(node, port) +
                        (portTargets(node, port).includes(null)
                          ? t(" · 未连接", " · Disconnected")
                          : "")
                      }
                      aria-pressed={Boolean(source?.id === node.id && connection.port === port)}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        setConnection({ id: node.id, port });
                        setCursor(null);
                        startGesture(event, { node, port });
                      }}
                      onClick={(event) => {
                        if (event.detail === 0) setConnection({ id: node.id, port });
                      }}
                    />
                  ))}
                  {selected === node.id &&
                    !source &&
                    nodePorts(node).map((port) => (
                      <Button
                        type="button"
                        key={"add-" + port}
                        className={`port-add ${port}`}
                        aria-label={t(
                          "从「{0}」添加节点",
                          "Add a node from “{0}”",
                          portLabel(node, port),
                        )}
                        title={t(
                          "从「{0}」添加节点",
                          "Add a node from “{0}”",
                          portLabel(node, port),
                        )}
                        style={
                          port.startsWith("choice:")
                            ? { top: height / 2 + portOffset(node, port) - 13 }
                            : undefined
                        }
                        onClick={(event) => {
                          const bounds = event.currentTarget.getBoundingClientRect();
                          onAdd({
                            source: node.id,
                            port,
                            at: { x: bounds.left, y: bounds.bottom + 3 },
                          });
                        }}
                      >
                        <Plus size={13} aria-hidden="true" />
                      </Button>
                    ))}
                </div>
              );
            })}
            {Object.entries(terminals)
              .filter(
                ([id]) =>
                  id === "finish" ||
                  (source && connection.port === "fail") ||
                  nodes.some((node) => nodePorts(node).includes("fail") && node.fail === ""),
              )
              .map(([id, position]) => {
                const { icon: Icon, name } = position;
                return (
                  <Button
                    type="button"
                    className={`terminal ${id}`}
                    key={id}
                    data-target={id}
                    style={{ left: position.x, top: position.y }}
                    onClick={() => {
                      if (source) wire(source.id, connection.port, id, connection.previous);
                    }}
                  >
                    <Icon size={17} aria-hidden="true" />
                    {name}
                  </Button>
                );
              })}
          </div>
        </div>
      </div>
      {showMap && (
        <Button
          className="canvas-map"
          type="button"
          title={t(
            "点击缩略图跳转，按 Enter 适应画布",
            "Click the minimap to jump. Press Enter to fit the canvas.",
          )}
          aria-label={t("画布缩略图", "Canvas minimap")}
          onClick={jumpMap}
        >
          <svg
            viewBox={`${left} ${top} ${canvasWidth - left} ${canvasHeight - top}`}
            aria-hidden="true"
          >
            {edges.map((item) => (
              <path
                key={item.key}
                d={item.d}
                className={`edge ${item.port}`}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {nodes.map((node) => (
              <rect
                key={node.id}
                x={node.x}
                y={node.y}
                width={width}
                height={height}
                rx="6"
                fill={node.id === selected ? "var(--link-selected)" : "var(--map-node)"}
              />
            ))}
            <rect
              className="map-frame"
              x={frame.x}
              y={frame.y}
              width={frame.width}
              height={frame.height}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </Button>
      )}
      <footer className="canvas-footer">
        <span role="status">
          {source
            ? t("选择目标节点，Esc 取消", "Choose a target node. Esc to cancel.")
            : edge
              ? t(
                  "拖动终点改线，Delete 删除",
                  "Drag an endpoint to reconnect. Press Delete to remove the connection.",
                )
              : panMode
                ? t("拖动平移画布", "Drag to pan")
                : t(
                    "滚轮平移 · ⌘/Ctrl + 滚轮缩放 · 双击添加节点",
                    "Scroll to pan · ⌘/Ctrl + scroll to zoom · Double-click to add a node",
                  )}
        </span>
        <div className="zoom-controls" aria-label={t("画布缩放", "Canvas zoom")}>
          <Button
            className="icon-button"
            type="button"
            aria-label={t("缩小", "Zoom out")}
            disabled={zoom <= zoomMin}
            onClick={() => zoomAt(zoom - 0.1)}
          >
            <Minus size={15} />
          </Button>
          <Button
            className="icon-button zoom-value"
            type="button"
            aria-label={t("恢复实际大小", "Reset zoom")}
            title={t("恢复实际大小", "Reset zoom")}
            onClick={() => zoomAt(1)}
          >
            {Math.round(zoom * 100)}%
          </Button>
          <Button
            className="icon-button"
            type="button"
            aria-label={t("放大", "Zoom in")}
            disabled={zoom >= zoomMax}
            onClick={() => zoomAt(zoom + 0.1)}
          >
            <Plus size={15} />
          </Button>
          <Button
            className="icon-button"
            type="button"
            aria-label={t("画布导航", "Canvas navigation")}
            title={t("画布导航", "Canvas navigation")}
            aria-pressed={showMap}
            onClick={() => setShowMap((value) => !value)}
          >
            <MapIcon size={15} />
          </Button>
          <Button
            className="icon-button"
            type="button"
            aria-label={t("适应画布", "Fit canvas")}
            title={t("适应画布", "Fit canvas")}
            onClick={fit}
          >
            <Focus size={15} />
          </Button>
        </div>
      </footer>
    </>
  );
}
