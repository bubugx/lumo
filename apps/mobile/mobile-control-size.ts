import { Platform } from "react-native";

const height = 32;
const targetSize = Platform.OS === "android" ? 48 : 44;

export const compactControl = {
  targetSize,
  inset: (targetSize - height) / 2,
  face: { minHeight: height, paddingVertical: 8, paddingHorizontal: 9, borderRadius: 6 },
  label: { fontSize: 13, lineHeight: 16, includeFontPadding: false },
};

export const mobileFormControl = {
  ...compactControl.label,
  lineHeight: 20,
};

export const mobilePanelText = { ...mobileFormControl, fontSize: 14 };

export const mobileSettingsRow = {
  minHeight: 48,
  paddingVertical: 8,
  paddingHorizontal: 14,
  borderRadius: 12,
  gap: 10,
};

export const mobileComposerSize = {
  minHeight: targetSize,
  maxHeight: 132,
  fontSize: Platform.OS === "web" ? 16 : 14,
  lineHeight: 22,
  padding: 8,
};
