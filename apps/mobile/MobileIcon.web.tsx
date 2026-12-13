import React, { useEffect } from "react";
import { Text } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import * as Font from "expo-font";

let loading: Promise<void> | undefined;
function loadIcons() {
  return (loading ??= Font.loadAsync(Ionicons.font).catch(() => {
    // Expo's font observer gives up after six seconds even while the browser
    // continues downloading. Keep the CSS font face alive and let it render
    // when ready, without rejecting an async componentDidMount promise.
  }));
}

export default function MobileIcon({
  name,
  size = 12,
  color,
  style,
  children,
  ...props
}: React.ComponentProps<typeof Ionicons>) {
  useEffect(() => {
    void loadIcons();
  }, []);
  const glyph = name ? Ionicons.glyphMap[name] : undefined;
  return (
    <Text
      selectable={false}
      allowFontScaling={false}
      {...props}
      style={[
        { fontSize: size, color },
        style,
        { fontFamily: Ionicons.getFontFamily(), fontWeight: "normal", fontStyle: "normal" },
      ]}
    >
      {typeof glyph === "number" ? String.fromCodePoint(glyph) : glyph || ""}
      {children}
    </Text>
  );
}
