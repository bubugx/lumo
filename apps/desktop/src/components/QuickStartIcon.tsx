import { isQuickStartPreset, quickStartIcons } from "../lib/quick-starts";

export function QuickStartIcon({ value, size }: { value: string; size: number }) {
  if (isQuickStartPreset(value)) {
    const Icon = quickStartIcons[value].glyph;
    return <Icon className="quick-start-icon" size={size} aria-hidden="true" />;
  }
  return (
    <img
      className="quick-start-icon"
      src={value}
      width={size}
      height={size}
      alt=""
      draggable={false}
    />
  );
}
