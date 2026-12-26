import { connectionMessage } from "./mobile-copy";
import { Platform, Alert } from "react-native";
import { palette } from "@lumo/design-tokens";
export const colors = { ...palette, accent: palette.brand };
export const navigationColors = {
  text: "#201d26",
  secondary: "#615c6b",
  accent: "#59448c",
  selected: "#ede8f8",
  grouped: "#f5f4f8",
  separator: "#e8e5ed",
  destructive: "#a82b3c",
};
export const warn = (message: string) => {
  const display = connectionMessage(message);
  if (Platform.OS === "web") window.alert(display);
  else Alert.alert("Lumo", display);
};
