/** Lumo's neutral surfaces and restrained brand accents, shared by native UI. */
export const palette = {
  surface: "#ffffff",
  canvas: "#f8f8f8",
  rail: "#eceef1",
  hover: "#f0f0f0",
  border: "#e8e8e8",
  text: "#272727",
  secondary: "#606060",
  muted: "#747474",
  strong: "#292929",
  messageLink: "#0064c9",
  brand: "#7769b2",
  brandSoft: "#f1eef8",
  mint: "#527d6d",
  mintSoft: "#edf4f0",
  warning: "#956c30",
  danger: "#b44f48",
} as const;

export function teamAvatarFallback(name: string) {
  const [first = "?"] = name.trim().normalize("NFC");
  const [initial] = first.toUpperCase();
  // Spread consecutive initials around the color wheel so they are easy to tell apart.
  const hue = ((initial.codePointAt(0) ?? 0) * 137) % 360;
  return {
    initial,
    backgroundColor: `hsl(${hue}, 58%, 85%)`,
    color: `hsl(${hue}, 62%, 24%)`,
  };
}
