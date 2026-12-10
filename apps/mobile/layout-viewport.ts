import { useEffect, useLayoutEffect, useState } from "react";
import { Platform } from "react-native";

// RN Web's window dimensions follow visualViewport (and thus the keyboard).
// Full-screen navigation surfaces must instead keep the layout viewport bounds.
export function useLayoutViewportHeight(windowHeight: number) {
  const read = () =>
    document.documentElement.clientHeight || window.innerHeight;
  const [height, setHeight] = useState(() =>
    Platform.OS === "web" ? read() : windowHeight,
  );
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const update = () => setHeight(read());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return Platform.OS === "web" ? height : windowHeight;
}

export function useVisualViewport() {
  const [bounds, setBounds] = useState<{ top: number; height: number }>();
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const viewport = window.visualViewport;
    let frame = 0;
    const update = () => {
      // Pinch zoom should magnify the page without resizing the app.
      const unscaled = viewport && Math.abs(viewport.scale - 1) < 0.01;
      const height = unscaled ? viewport.height : document.documentElement.clientHeight;
      const top = unscaled ? Math.max(0, viewport.offsetTop) : 0;
      setBounds(previous => previous?.height === height && previous.top === top
        ? previous : { height, top });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return bounds;
}
