import { Platform, Alert } from "react-native";
import { palette } from "@lumo/design-tokens";
export const colors = { ...palette, accent: palette.brand };
export const warn = (message: string) => {
  if (Platform.OS === "web") window.alert(message);
  else Alert.alert("Lumo", message);
};
