import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@lumo/ui";
import { NetworkAtmosphere } from "./NetworkAtmosphere.jsx";
import {
  Focus,
  Minus,
  Plus,
  LocateFixed,
  Move,
  Orbit,
  AlertTriangle,
} from "lucide-react";
import { labels } from "@lumo/team-view/model.mjs";
import { ArrowUpRight, Package } from "lucide-react";

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const RoleCard = memo(function RoleCard({
  node,
  onSelect,
  onFocus,
  onHover,
  onFocusRole,
}) {
  const globeId = useId().replace(/:/g, "");
  const { health, working } = node;
  const statusLabel =
    {
      retrying: "连接重试",
      model_wait: "等待模型",
      tool_wait: "等待工具",
      checkpoint: "阶段交接",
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
      aria-label={`查看${node.name} · ${node.completed} / ${node.total} 项任务 · ${statusLabel}`}
    >
      <span className="network-node-top">
        <span className="node-stage">
          {node.coordinator ? "总调度" : "协作成员"}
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
              <ellipse
                cx="32"
                cy="32"
                rx="8"
                ry="20"
                transform="rotate(-20 32 32)"
              />
              <ellipse
                cx="32"
                cy="32"
                rx="16"
                ry="20"
                transform="rotate(-20 32 32)"
              />
              <ellipse
                cx="32"
                cy="25"
                rx="20"
                ry="6"
                transform="rotate(-20 32 25)"
              />
              <ellipse
                cx="32"
                cy="39"
                rx="20"
                ry="6"
                transform="rotate(-20 32 39)"
              />
            </g>
            <path
              d="M 6 42 C 20 45, 45 34, 58 21"
              className="globe-orbit front"
            />
            <circle cx="18" cy="18" r="1.5" className="globe-highlight" />
          </svg>
          {working && <i className="planet-satellite" />}
        </span>
        <span>
          <strong>{node.name}</strong>
          <small>{node.task?.title || "等待派工"}</small>
        </span>
      </span>
      <span className="role-card-footer">
        <span>
          {node.completed} / {node.total} 项完成
        </span>
        <span>
          <Package size={12} aria-hidden="true" />
          {node.artifacts.length + node.resources.length} 件成果
        </span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </span>
    </Button>
  );
});
export function NetworkScene({ graph, sessionId, onSelect, motion, active }) {
  const viewport = useRef(null),
    drag = useRef(null),
    manual = useRef(false),
    cameraRef = useRef(null),
    sizeRef = useRef({ width: 1, height: 1 });
  const [camera, setCamera] = useState({ x: 0, y: 0, scale: 1 }),
    [dragging, setDragging] = useState(false),
    [hovered, setHovered] = useState(null),
    [focused, setFocused] = useState(null),
    [size, setSize] = useState({ width: 1, height: 1 });
  const highlighted = hovered || focused;
  const pulsing = new Set(
    motion && active
      ? graph.edges
          .filter(
            (edge) =>
              edge.flowing &&
              (!highlighted || [edge.from, edge.to].includes(highlighted)),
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
        Math.max(
          0.015,
          Math.min(
            (s.width - 64) / graph.width,
            (s.height - 100) / graph.height,
          ),
        ),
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
    const observer = new ResizeObserver(([entry]) => {
      const next = {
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
    Math.max(
      0.015,
      Math.min(size.width / graph.width, size.height / graph.height) * 0.7,
    ),
  );
  const zoom = (factor, point) =>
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
      Math.max(
        0.4,
        Math.min(
          size.width / (node.width + 80),
          size.height / (node.height + 120),
        ),
      ),
    );
    setCamera({
      scale,
      x: size.width / 2 - (node.x + node.width / 2) * scale,
      y: size.height / 2 - (node.y + node.height / 2) * scale,
    });
  };
  return (
    <section className="network-scene" aria-label="角色协作网络">
      <div className="network-caption">
        <div>
          <Orbit size={14} />
          <h2>角色协作网络</h2>
        </div>
        <span>
          {graph.nodes.length} 个角色 · {graph.edges.length} 条协作关系
        </span>
      </div>
      <div
        className={`network-viewport ${dragging ? "is-panning" : ""}`}
        ref={viewport}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.target.closest("button")) return;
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
              const connected =
                highlighted === edge.from || highlighted === edge.to;
              const flow = pulsing.has(edge);
              const delay = -(index % 7) * 0.37;
              return (
                <g
                  key={edge.id}
                  className={
                    connected ? "edge-route is-connected" : "edge-route"
                  }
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
                  <circle
                    className="edge-port"
                    cx={edge.source[0]}
                    cy={edge.source[1]}
                    r="3.5"
                  />
                  <circle
                    className="edge-port"
                    cx={edge.target[0]}
                    cy={edge.target[1]}
                    r="3.5"
                  />
                  {flow && (
                    <>
                      <path
                        className="edge-stream"
                        d={edge.path}
                        pathLength="100"
                      />
                      <g className="dispatch-packet">
                        <circle className="packet-halo" r="10" />
                        <path
                          className="packet-tail"
                          d="M -20 0 Q -8 -4 2 0 Q -8 4 -20 0"
                        />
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
            <h3>等待总调度派工</h3>
            <p>分工确定后，实际任务与交接关系会在这里连接。</p>
          </div>
        )}
      </div>
      {graph.missing > 0 && (
        <div className="network-warning" role="status">
          <AlertTriangle size={12} />
          {graph.missing} 条任务来源尚未载入
        </div>
      )}
      <div className="network-bottom">
        <div className="network-legend">
          <span>
            <i className="assignment-key" />
            派工
          </span>
          <span>
            <i className="handoff-key-line" />
            交接
          </span>
          <span>
            <i className="dependency-key" />
            依赖
          </span>
        </div>
        <div className="network-controls">
          <Button
            className="icon-control"
            aria-label="缩小网络"
            onClick={() => zoom(1 / 1.25)}
          >
            <Minus size={14} />
          </Button>
          <output aria-label="网络缩放比例">
            {Math.round(camera.scale * 100)}%
          </output>
          <Button
            className="icon-control"
            aria-label="放大网络"
            onClick={() => zoom(1.25)}
          >
            <Plus size={14} />
          </Button>
          <Button className="icon-control" aria-label="适应窗口" onClick={fit}>
            <Focus size={14} />
          </Button>
          <Button
            className="icon-control"
            aria-label="定位当前角色"
            onClick={focusRunning}
          >
            <LocateFixed size={14} />
          </Button>
        </div>
      </div>
      <span className="network-hint">
        <Move size={10} />
        拖动平移 · Ctrl / ⌘ + 滚轮缩放
      </span>
    </section>
  );
}
