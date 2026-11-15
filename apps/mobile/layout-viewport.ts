import { useEffect, useState } from "react";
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
