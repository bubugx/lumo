import React, { useEffect, useRef, useState } from "react";
import { Animated, AppState, Easing, Image, View } from "react-native";
import type { LumoAppearanceView, LumoMotionState } from "@lumo/protocol/lumo";

export function LumoAvatar({
  appearance,
  state,
  size = 30,
  reducedMotion = false,
  testID,
}: {
  appearance?: LumoAppearanceView;
  state: LumoMotionState;
  size?: number;
  reducedMotion?: boolean;
  testID?: string;
}) {
  const phase = useRef(new Animated.Value(0)).current;
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const [failedVersion, setFailedVersion] = useState<string>();
  const image = appearance?.version === failedVersion ? undefined : appearance;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) =>
      setForeground(next === "active"),
    );
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    phase.stopAnimation();
    phase.setValue(0);
    if (
      reducedMotion ||
      !foreground ||
      ["idle", "paused", "cancelled", "error", "stopping"].includes(state)
    )
      return;
    const duration =
      state === "running" ? 650 : state === "completed" ? 450 : state === "queued" ? 1600 : 1200;
    const sequence = Animated.sequence([
      Animated.timing(phase, {
        toValue: 1,
        duration,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: true,
        isInteraction: false,
      }),
      Animated.timing(phase, {
        toValue: 0,
        duration,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: true,
        isInteraction: false,
      }),
    ]);
    const animation = state === "completed" ? sequence : Animated.loop(sequence);
    animation.start();
    return () => {
      animation.stop();
      phase.stopAnimation();
    };
  }, [state, foreground, reducedMotion, phase]);
  const lift = state === "running" || state === "completed" ? -3 : -1.5;
  const tilt =
    state === "thinking"
      ? "-5deg"
      : state === "approval"
        ? "5deg"
        : state === "completed"
          ? "-6deg"
          : "2deg";
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{ width: size, height: size, pointerEvents: "none" }}
    >
      <Animated.View
        style={{
          width: size,
          height: size,
          transform: [
            { translateY: phase.interpolate({ inputRange: [0, 1], outputRange: [0, lift] }) },
            { rotate: phase.interpolate({ inputRange: [0, 1], outputRange: ["0deg", tilt] }) },
          ],
        }}
      >
        <Image
          key={image?.version ?? "default"}
          source={image ? { uri: image.image } : require("./assets/lumo.png")}
          onError={image && (() => setFailedVersion(image.version))}
          resizeMode="contain"
          style={{ width: size, height: size }}
        />
      </Animated.View>
    </View>
  );
}
