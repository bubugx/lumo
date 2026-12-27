import { uiText, useUiLocale } from "@lumo/ui/locale";
import React, { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@lumo/ui";
import { NetworkAtmosphere } from "./NetworkAtmosphere.tsx";
import { Focus, Minus, Plus, LocateFixed, Move, Orbit, AlertTriangle } from "lucide-react";
import { labels } from "@lumo/team-view/model";
import { ArrowUpRight, Package } from "lucide-react";

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const RoleCard = memo(function RoleCard({
  node,
  onSelect,
  onFocus,
  onHover,
  onFocusRole,
}: {
  node: Record<string, any>;
  onSelect: (id: string) => void;
  onFocus: (node: any) => void;
  onHover: (id: string | null) => void;
  onFocusRole: (id: string | null) => void;
}) {
  useUiLocale();
  const globeId = useId().replace(/:/g, "");
  const { health, working } = node;
  const statusLabel =
    {
      retrying: uiText("连接重试", "Retrying connection"),
      model_wait: uiText("等待模型", "Waiting for model"),
      tool_wait: uiText("等待工具", "Waiting for tool"),
      checkpoint: uiText("阶段交接", "Stage handoff"),
    }[health] ||
    labels[node.status] ||
    node.status;
  return (
    <Button
      className={`network-node ${node.status} ${working ? "is-working" : ""}`}
      data-role-node={node.id}
      data-health={health}
      data-coordinator={node.coordinator || undefined}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
      }}
      onClick={() => onSelect(node.id)}
      onFocus={() => {
        onFocus(node);
        onFocusRole(node.id);
      }}
      onBlur={() => onFocusRole(null)}
      onPointerEnter={() => onHover(node.id)}
      onPointerLeave={() => onHover(null)}
      aria-label={uiText(
        "查看{0} · {1} / {2} 项任务 · {3}",
        "View {0} · {1} of {2} tasks · {3}",
        node.name,
        node.completed,
        node.total,
        statusLabel,
      )}
    >
      <span className="network-node-top">
        <span className="node-stage">
          {node.coordinator ? uiText("总调度", "Coordinator") : uiText("协作成员", "Team member")}
        </span>
        <span className="node-status">
          <i />
          {statusLabel}
        </span>
      </span>
      <span className="node-identity">
        <span className="node-planet" aria-hidden="true">
          <span className="planet-halo" />
          <svg viewBox="0 0 64 64" className="planet-globe">
            <defs>
              <radialGradient id={globeId} cx="28%" cy="22%" r="80%">
                <stop offset="0" stopColor="#d9f4ff" stopOpacity=".7" />
                <stop offset=".3" stopColor="#6c9eba" />
                <stop offset=".65" stopColor="#244d6e" />
                <stop offset="1" stopColor="#071324" />
              </radialGradient>
              <clipPath id={globeId + "clip"}>
                <circle cx="32" cy="32" r="20" />
              </clipPath>
            </defs>
            <ellipse
              cx="32"
              cy="32"
              rx="30"
              ry="9"
              transform="rotate(-27 32 32)"
              className="globe-orbit back"
            />
            <circle
              cx="32"
              cy="32"
              r="20"
              fill={"url(#" + globeId + ")"}
              className="globe-sphere"
            />
            <g clipPath={"url(#" + globeId + "clip)"} className="globe-grid">
              <ellipse cx="32" cy="32" rx="8" ry="20" transform="rotate(-20 32 32)" />
              <ellipse cx="32" cy="32" rx="16" ry="20" transform="rotate(-20 32 32)" />
              <ellipse cx="32" cy="25" rx="20" ry="6" transform="rotate(-20 32 25)" />
              <ellipse cx="32" cy="39" rx="20" ry="6" transform="rotate(-20 32 39)" />
            </g>
            <path d="M 6 42 C 20 45, 45 34, 58 21" className="globe-orbit front" />
            <circle cx="18" cy="18" r="1.5" className="globe-highlight" />
          </svg>
          {working && <i className="planet-satellite" />}
        </span>
        <span>
          <strong>{node.name}</strong>
          <small>{node.task?.title || uiText("等待派工", "Awaiting assignment")}</small>
        </span>
      </span>
      <span className="role-card-footer">
        <span>
          {node.completed} / {node.total} {uiText("项完成", "completed")}
        </span>
        <span>
          <Package size={12} aria-hidden="true" />
          {node.artifacts.length + node.resources.length} {uiText("件成果", "deliverables")}
        </span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </span>
    </Button>
  );
});
export function NetworkScene({ graph, sessionId, onSelect, motion, active }: any) {
  const viewport = useRef<any>(null),
    drag = useRef<any>(null),
    manual = useRef(false),
    cameraRef = useRef<any>(null),
    sizeRef = useRef<any>({ width: 1, height: 1 });
  const [camera, setCamera] = useState<any>({ x: 0, y: 0, scale: 1 }),
    [dragging, setDragging] = useState(false),
    [hovered, setHovered] = useState<any>(null),
    [focused, setFocused] = useState<any>(null),
    [size, setSize] = useState<any>({ width: 1, height: 1 });
  const highlighted = hovered || focused;
  const pulsing = new Set(
    motion && active
      ? graph.edges
          .filter(
            (edge) => edge.flowing && (!highlighted || [edge.from, edge.to].includes(highlighted)),
          )
          .slice(0, 24)
      : [],
  );
  const uid = useId().replace(/:/g, ""),
    marker = `arrow-${uid}`;
  const fit = () => {
    const s = sizeRef.current,
      scale = Math.min(
        1.15,
        Math.max(0.015, Math.min((s.width - 64) / graph.width, (s.height - 100) / graph.height)),
      );
    manual.current = false;
    setCamera({
      x: (s.width - graph.width * scale) / 2,
      y: (s.height - graph.height * scale) / 2,
      scale,
    });
  };
  cameraRef.current = camera;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]: any) => {
      const next: Record<string, any> = {
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      };
      sizeRef.current = next;
      setSize(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    manual.current = false;
    fit();
  }, [sessionId]);
  useEffect(() => {
    if (!manual.current) fit();
  }, [size.width, size.height, graph.width, graph.height]);
  const minScale = Math.min(
    0.15,
    Math.max(0.015, Math.min(size.width / graph.width, size.height / graph.height) * 0.7),
  );
  const zoom = (factor: number, point?: { x: number; y: number }) =>
    setCamera((old) => {
      const scale = clamp(old.scale * factor, minScale, 2),
        p = point || {
          x: sizeRef.current.width / 2,
          y: sizeRef.current.height / 2,
        };
      manual.current = true;
      return {
        scale,
        x: p.x - ((p.x - old.x) * scale) / old.scale,
        y: p.y - ((p.y - old.y) * scale) / old.scale,
      };
    });
  // A non-passive listener confines trackpad zoom/pan to the network viewport.
  useEffect(() => {
    const el = viewport.current;
    const wheel = (e) => {
      e.preventDefault();
      manual.current = true;
      if (e.ctrlKey || e.metaKey) {
        const box = el.getBoundingClientRect();
        zoom(Math.exp(-e.deltaY * 0.01), {
          x: e.clientX - box.left,
          y: e.clientY - box.top,
        });
      } else setCamera((c) => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [minScale]);
  const focusNode = useCallback((node) => {
    const c = cameraRef.current,
      s = sizeRef.current,
      x = c.x + node.x * c.scale,
      y = c.y + node.y * c.scale;
    if (
      x < 0 ||
      y < 0 ||
      x + node.width * c.scale > s.width ||
      y + node.height * c.scale > s.height
    ) {
      manual.current = true;
      setCamera({
        ...c,
        x: s.width / 2 - (node.x + node.width / 2) * c.scale,
        y: s.height / 2 - (node.y + node.height / 2) * c.scale,
      });
    }
  }, []);
  const focusRunning = () => {
    const node =
      graph.nodes.find((node) => node.working) ||
      graph.nodes.find((node) => node.status === "running") ||
      graph.nodes.find((node) => node.coordinator) ||
      graph.nodes[0];
    if (!node) return;
    manual.current = true;
    const scale = Math.min(
      1.15,
      Math.max(0.4, Math.min(size.width / (node.width + 80), size.height / (node.height + 120))),
    );
    setCamera({
      scale,
      x: size.width / 2 - (node.x + node.width / 2) * scale,
      y: size.height / 2 - (node.y + node.height / 2) * scale,
    });
  };
  return (
    <section
      className="network-scene"
      aria-label={uiText("角色协作网络", "Role collaboration network")}
    >
      <div className="network-caption">
        <div>
          <Orbit size={14} />
          <h2>{uiText("角色协作网络", "Role collaboration network")}</h2>
        </div>
        <span>
          {graph.nodes.length} {uiText("个角色 ·", "roles ·")} {graph.edges.length}{" "}
          {uiText("条协作关系", "connections")}
        </span>
      </div>
      <div
        className={`network-viewport ${dragging ? "is-panning" : ""}`}
        ref={viewport}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
          manual.current = true;
          drag.current = { originX: e.clientX, originY: e.clientY, ...camera };
          setDragging(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d)
            setCamera({
              x: d.x + e.clientX - d.originX,
              y: d.y + e.clientY - d.originY,
              scale: d.scale,
            });
        }}
        onPointerUp={() => {
          drag.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDragging(false);
        }}
      >
        <NetworkAtmosphere motion={motion} />
        <div
          className="network-canvas"
          data-highlighted={!!highlighted}
          style={{
            width: graph.width,
            height: graph.height,
            transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.scale})`,
          }}
        >
          <svg
            className="network-edges"
            width={graph.width}
            height={graph.height}
            aria-hidden="true"
          >
            <defs>
              <marker
                id={marker}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 1 1 L 9 5 L 1 9" />
              </marker>
            </defs>
            {graph.edges.map((edge, index) => {
              const connected = highlighted === edge.from || highlighted === edge.to;
              const flow = pulsing.has(edge);
              const delay = -(index % 7) * 0.37;
              return (
                <g
                  key={edge.id}
                  className={connected ? "edge-route is-connected" : "edge-route"}
                  data-kind={edge.kind}
                  data-active={active && edge.flowing}
                  data-from={edge.from}
                  data-to={edge.to}
                >
                  <path className="edge-aura" d={edge.path} />
                  <path
                    className={`network-edge ${edge.kind}`}
                    d={edge.path}
                    markerEnd={`url(#${marker})`}
                  />
                  <circle className="edge-port" cx={edge.source[0]} cy={edge.source[1]} r="3.5" />
                  <circle className="edge-port" cx={edge.target[0]} cy={edge.target[1]} r="3.5" />
                  {flow && (
                    <>
                      <path className="edge-stream" d={edge.path} pathLength="100" />
                      <g className="dispatch-packet">
                        <circle className="packet-halo" r="10" />
                        <path className="packet-tail" d="M -20 0 Q -8 -4 2 0 Q -8 4 -20 0" />
                        <circle className="packet-core" r="3" />
                        <animateMotion
                          dur="2.75s"
                          begin={`${delay}s`}
                          repeatCount="indefinite"
                          rotate="auto"
                          path={edge.path}
                        />
                      </g>
                      <circle className="dispatch-packet trail" r="2">
                        <animateMotion
                          dur="2.75s"
                          begin={`${delay - 1.28}s`}
                          repeatCount="indefinite"
                          path={edge.path}
                        />
                      </circle>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
          {graph.nodes.map((node) => (
            <RoleCard
              key={node.id}
              node={node}
              onSelect={onSelect}
              onFocus={focusNode}
              onHover={setHovered}
              onFocusRole={setFocused}
            />
          ))}
        </div>
        {!graph.nodes.length && (
          <div className="network-empty">
            <Orbit size={40} />
            <h3>{uiText("等待总调度派工", "Awaiting assignments from the coordinator")}</h3>
            <p>
              {uiText(
                "分工确定后，实际任务与交接关系会在这里连接。",
                "Assigned tasks and their handoffs will appear here.",
              )}
            </p>
          </div>
        )}
      </div>
      {graph.missing > 0 && (
        <div className="network-warning" role="status">
          <AlertTriangle size={12} />
          {graph.missing} {uiText("条任务来源尚未载入", "task sources still loading")}
        </div>
      )}
      <div className="network-bottom">
        <div className="network-legend">
          <span>
            <i className="assignment-key" />
            {uiText("派工", "Assignment")}
          </span>
          <span>
            <i className="handoff-key-line" />
            {uiText("交接", "Handoff")}
          </span>
          <span>
            <i className="dependency-key" />
            {uiText("依赖", "Dependency")}
          </span>
        </div>
        <div className="network-controls">
          <Button
            className="icon-control"
            aria-label={uiText("缩小网络", "Zoom out")}
            onClick={() => zoom(1 / 1.25)}
          >
            <Minus size={14} />
          </Button>
          <output aria-label={uiText("网络缩放比例", "Network zoom")}>
            {Math.round(camera.scale * 100)}%
          </output>
          <Button
            className="icon-control"
            aria-label={uiText("放大网络", "Zoom in")}
            onClick={() => zoom(1.25)}
          >
            <Plus size={14} />
          </Button>
          <Button
            className="icon-control"
            aria-label={uiText("适应窗口", "Fit to view")}
            onClick={fit}
          >
            <Focus size={14} />
          </Button>
          <Button
            className="icon-control"
            aria-label={uiText("定位当前角色", "Center current role")}
            onClick={focusRunning}
          >
            <LocateFixed size={14} />
          </Button>
        </div>
      </div>
      <span className="network-hint">
        <Move size={10} />
        {uiText("拖动平移 · Ctrl / ⌘ + 滚轮缩放", "Drag to pan · Ctrl or ⌘ + scroll to zoom")}
      </span>
    </section>
  );
}
