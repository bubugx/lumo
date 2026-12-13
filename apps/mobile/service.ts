import { Platform } from "react-native";
import { normalizeServer } from "@lumo/protocol";

// The pairing link supplies the relay for each device. This origin is used for
// deployment-wide requests such as updates and usage reporting.
const configured = process.env.EXPO_PUBLIC_LUMO_API;
const origin =
  configured && configured !== "same-origin"
    ? configured
    : Platform.OS === "web" && typeof location !== "undefined"
      ? location.origin
      : undefined;

export const mobileService = origin ? normalizeServer(origin) : undefined;
