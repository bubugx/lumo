import React, { memo, useEffect, useRef } from "react";

const starfield = Array.from({ length: 132 }, (_, index) => {
  const depth = index < 82 ? 0 : index < 117 ? 1 : 2;
  return {
    x: ((index * 167 + 31) % 997) / 997,
    y: ((index * 283 + 97) % 991) / 991,
    depth,
    phase: index * 2.37,
    radius: [0.65, 1.1, 1.55][depth] + (index % 3) * 0.12,
  };
});
const drift: any[] = [3, 8, 17];
const rise: any[] = [2, 4, 8];
const baseAlpha: any[] = [0.31, 0.48, 0.69];
const starColor: any[] = ["#8cb6fa", "#b9d9ff", "#c1f9ef"];
const wrap = (position, extent) => ((position % extent) + extent) % extent;

// The particle canvas is independent of the task graph and paints at 30 fps.
export const NetworkAtmosphere = memo(function NetworkAtmosphere({ motion }: { motion: boolean }) {
  const ref = useRef<any>(null);
  const playhead = useRef(0);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let width = 1;
    let height = 1;
    let frame = 0;
    let previous;
    const paint = () => {
      const time = playhead.current;
      ctx.clearRect(0, 0, width, height);
      for (const star of starfield) {
        const { depth, phase, radius } = star;
        const x = wrap(star.x * width + time * drift[depth], width);
        const y = wrap(
          star.y * height - time * rise[depth] + Math.sin(time * 0.45 + phase) * depth * 4,
          height,
        );
        const alpha = baseAlpha[depth] * (0.72 + Math.sin(time * 1.3 + phase) * 0.28);
        ctx.fillStyle = starColor[depth];
        if (depth === 2) {
          ctx.globalAlpha = alpha * 0.1;
          ctx.beginPath();
          ctx.arc(x, y, radius * 3.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = alpha * 0.32;
          ctx.fillRect(x - radius * 4, y - 0.45, radius * 5, 0.9);
        }
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    const resize = new ResizeObserver(([entry]: any) => {
      width = Math.max(1, entry.contentRect.width);
      height = Math.max(1, entry.contentRect.height);
      const ratio = Math.min(1.5, devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      paint();
    });
    resize.observe(canvas);
    const tick = (now) => {
      if (previous === undefined || now - previous >= 32) {
        if (previous !== undefined) playhead.current += Math.min(0.08, (now - previous) / 1000);
        previous = now;
        paint();
      }
      frame = requestAnimationFrame(tick);
    };
    if (motion) frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [motion]);
  return (
    <div className="network-atmosphere" aria-hidden="true">
      <div className="space-aura" />
      <div className="space-floor" />
      <div className="space-horizon" />
      <canvas ref={ref} />
      <div className="space-orbit outer" />
      <div className="space-orbit inner" />
    </div>
  );
});
