import React, { useLayoutEffect, useRef } from "react";
import { canAnimate, subscribeMotion } from "@lumo/ui/motion";
import { transformPoint, worldMatrix } from "./interaction.ts";

const colors: any[] = ["#635df2", "#008f87", "#d65388", "#337bdc", "#b7711d"];
const step = 760;
const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function constructionTargets(doc, previous, page) {
  const edit = doc.lastEdit;
  if (edit?.source !== "agent" || edit.revision !== doc.revision) return [];
  return (edit.nodeIds || [])
    .flatMap((id) => {
      const node = doc.nodes[id];
      if (!node || node.type === "PAGE") return [];
      let ancestor = node;
      let depth = 0;
      while (
        ancestor &&
        ancestor.id !== page &&
        ancestor.visible !== false &&
        ancestor.opacity !== 0
      ) {
        ancestor = doc.nodes[ancestor.parentId];
        depth++;
      }
      if (ancestor?.id !== page) return [];
      return [
        {
          id,
          depth,
          width: Math.max(1, node.width),
          height: Math.max(1, node.height),
          matrix: worldMatrix(doc, id),
          reveal: !previous.nodes[id] && !node.children.length,
        },
      ];
    })
    .sort((a, b) => a.depth - b.depth || a.matrix[5] - b.matrix[5] || a.matrix[4] - b.matrix[4]);
}

export function AgentConstruction({ targets, pan, zoom, scene }: any) {
  const overlay = useRef<SVGSVGElement>(null);
  const camera = useRef<any>({ pan, zoom });

  useLayoutEffect(() => {
    camera.current = { pan, zoom };
  }, [pan, zoom]);
  useLayoutEffect(() => {
    const svg = overlay.current;
    if (!canAnimate()) return;
    let { clientWidth: width, clientHeight: height } = svg.parentElement;
    const project = (point) => {
      const { pan, zoom } = camera.current;
      return { x: point.x * zoom + pan.x, y: point.y * zoom + pan.y };
    };
    const visible = (target) => {
      const corners = [
        [0, 0],
        [target.width, 0],
        [0, target.height],
        [target.width, target.height],
      ].map(([x, y]) => project(transformPoint(target.matrix, { x, y })));
      return !["x", "y"].some((axis) => {
        const coordinates = corners.map((point) => point[axis]);
        return (
          Math.max(...coordinates) < 0 || Math.min(...coordinates) > (axis === "x" ? width : height)
        );
      });
    };
    const work = targets.filter(visible).slice(0, 20);
    if (!work.length) return;
    const count = Math.min(colors.length, Math.ceil(work.length / 2));
    const outlines = Array.from(svg.querySelectorAll<SVGElement>(".agent-outline"));
    const cursors = Array.from(svg.querySelectorAll<SVGElement>(".agent-flight")).slice(0, count);
    const animations: any[] = [];
    const fadeOutline = (outline, delay) => {
      animations.push(
        outline.animate(
          [
            { opacity: 0, strokeDashoffset: 1 },
            { opacity: 1, strokeDashoffset: 0, offset: 0.36 },
            { opacity: 0.7, offset: 0.65 },
            { opacity: 0, strokeDashoffset: 0 },
          ],
          { delay, duration: 680 },
        ),
      );
    };
    work.forEach((target, index) => {
      const lane = index % count;
      const delay = Math.floor(index / count) * step + lane * 67 + 320;
      const outline = outlines[targets.indexOf(target)];
      outline.style.setProperty("--agent-ink", colors[lane]);
      fadeOutline(outline, delay);
      if (target.reveal) {
        const node = scene.current?.querySelector(`[data-node-id="${CSS.escape(target.id)}"]`);
        if (node)
          animations.push(
            node.animate([{ opacity: 0 }, { opacity: Number(node.getAttribute("opacity") ?? 1) }], {
              delay: delay + 35,
              duration: 220,
              fill: "backwards",
              easing: "ease-out",
            }),
          );
      }
    });

    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      for (const cursor of cursors) cursor.style.opacity = "0";
      for (const animation of animations) animation.cancel();
    };
    if (canAnimate()) {
      const start = performance.now();
      const placement = (target, end = false) => {
        const size = end
          ? Math.min(42 / camera.current.zoom, target.width * 0.32, target.height * 0.7)
          : 0;
        const point = project(transformPoint(target.matrix, { x: size, y: size }));
        return { x: clamp(point.x, 9, width - 12), y: clamp(point.y, 9, height - 12) };
      };
      const draw = (now) => {
        let active = false;
        cursors.forEach((cursor, lane) => {
          const time = now - start - lane * 67;
          const last = Math.floor((work.length - 1 - lane) / count);
          const round = Math.min(last, Math.max(0, Math.floor(time / step)));
          if (time < 0 || time >= (last + 1) * step + 360) {
            cursor.style.opacity = "0";
            if (time < 0) active = true;
            return;
          }
          active = true;
          const target = work[lane + round * count];
          const to = placement(target);
          const side = lane % 2 ? 1 : -1;
          const from = round
            ? placement(work[lane + (round - 1) * count], true)
            : {
                x: clamp(to.x + side * (100 + lane * 18), 12, width - 12),
                y: clamp(to.y + 120 - lane * 34, 12, height - 12),
              };
          const local = time - round * step;
          const travel = clamp(local / 320, 0, 1);
          const curve = Math.sin(Math.PI * travel) * (25 + lane * 4);
          let point = mix(from, to, 1 - Math.pow(1 - travel, 3));
          point.y -= curve;
          if (local >= 320)
            point = mix(to, placement(target, true), clamp((local - 320) / 235, 0, 1));
          const exit = clamp((local - step) / 360, 0, 1);
          cursor.setAttribute(
            "transform",
            `translate(${point.x + side * 34 * exit} ${point.y - 28 * exit})`,
          );
          cursor.style.opacity = String(Math.min(1, round ? 1 : time / 105) * (1 - exit));
          const pulse = clamp((local - 320) / 330, 0, 1);
          const pulseCircle = cursor.firstElementChild as SVGCircleElement;
          pulseCircle.setAttribute("r", String(3 + 15 * pulse));
          pulseCircle.style.opacity = String(pulse > 0 ? 0.82 * (1 - pulse) : 0);
        });
        if (active) frame = requestAnimationFrame(draw);
      };
      frame = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(() => {
      ({ clientWidth: width, clientHeight: height } = svg.parentElement);
    });
    observer.observe(svg.parentElement);
    const unsubscribe = subscribeMotion(() => {
      if (!canAnimate()) stop();
    });
    return () => {
      stop();
      observer.disconnect();
      unsubscribe();
    };
  }, [targets, scene]);

  return (
    <svg ref={overlay} className="agent-construction" width="100%" height="100%" aria-hidden="true">
      <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
        {targets.map((target) => (
          <rect
            key={target.id}
            className="agent-outline"
            data-agent-node={target.id}
            pathLength="1"
            transform={`matrix(${target.matrix.join(" ")})`}
            width={target.width}
            height={target.height}
            rx={3 / zoom}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
      {colors.map((color, lane) => (
        <g key={color} className="agent-flight" style={{ "--agent-ink": color }}>
          <circle className="agent-flight-pulse" fill="none" strokeWidth="1.6" />
          <path
            className="agent-flight-arrow"
            d="M0 0 17 9 9 11 6 19Z"
            stroke="white"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          {lane === 0 && (
            <g className="agent-flight-label" transform="translate(13 15)">
              <rect width="47" height="20" rx="5" />
              <text x="8" y="14" fill="white" fontSize="11" fontWeight="600">
                Agent
              </text>
            </g>
          )}
        </g>
      ))}
    </svg>
  );
}
