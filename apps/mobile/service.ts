import { Platform } from "react-native";

// A hosted mobile page uses its own verified origin. Native builds can point
// to another deployment explicitly; public releases default to the domain.
export const mobileService = process.env.EXPO_PUBLIC_LUMO_API ||
  (Platform.OS === "web" && typeof location !== "undefined" ? location.origin : "https://lumo.org.cn");
