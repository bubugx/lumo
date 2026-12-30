import { Platform } from "react-native";

const height = 32;
const targetSize = Platform.OS === "android" ? 48 : 44;

export const compactControl = {
  targetSize,
  inset: (targetSize - height) / 2,
  face: { minHeight: height, paddingVertical: 8, paddingHorizontal: 9, borderRadius: 6 },
  label: { fontSize: 13, lineHeight: 16, includeFontPadding: false },
};
