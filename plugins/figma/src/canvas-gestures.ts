export function bindCanvasGestures(element, readCamera, updateCamera) {
  let pinch = null;
  const onCanvas = (event) => event.target === element || !!event.target.closest?.(".scene-svg");
  const position = (event) => {
    const rect = element.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const scaleAt = (ratio, from, to = from) => {
    const { zoom, pan } = readCamera();
    const next = Math.max(0.05, Math.min(8, zoom * ratio));
    updateCamera({
      zoom: next,
      pan: {
        x: to.x - ((from.x - pan.x) * next) / zoom,
        y: to.y - ((from.y - pan.y) * next) / zoom,
      },
    });
  };
  const wheel = (event) => {
    if (!onCanvas(event)) return;
    event.preventDefault();
    // WebKit can emit wheel events alongside its native pinch gesture.
    if (pinch) return;
    const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1;
    const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
    if (event.ctrlKey || event.metaKey) {
      scaleAt(Math.exp(-event.deltaY * unitY * 0.01), position(event));
    } else {
      const { zoom, pan } = readCamera();
      updateCamera({
        zoom,
        pan: { x: pan.x - event.deltaX * unitX, y: pan.y - event.deltaY * unitY },
      });
    }
  };
  const start = (event) => {
    if (!onCanvas(event)) return;
    event.preventDefault();
    pinch = { scale: event.scale || 1, point: position(event) };
  };
  const change = (event) => {
    if (!pinch || !(event.scale > 0)) return;
    event.preventDefault();
    const point = position(event);
    scaleAt(event.scale / pinch.scale, pinch.point, point);
    pinch = { scale: event.scale, point };
  };
  const end = (event) => {
    if (!pinch) return;
    event.preventDefault();
    pinch = null;
  };
  const listeners: Record<string, any> = {
    wheel,
    gesturestart: start,
    gesturechange: change,
    gestureend: end,
  };
  for (const [type, listener] of Object.entries(listeners))
    element.addEventListener(type, listener, { passive: false });
  return () => {
    for (const [type, listener] of Object.entries(listeners))
      element.removeEventListener(type, listener);
  };
}
