import { t as translate } from "../lib/i18n";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { Monitor, Moon, Palette, Sun, Check } from "lucide-react";
import { defaultTheme, useTheme, type ThemeMode, type ThemeBase } from "../lib/theme";
import { Select } from "./Select";
const modes = [
  {
    id: "light",
    get label() {
      return translate("亮色", "Light");
    },
    icon: Sun,
  },
  {
    id: "dark",
    get label() {
      return translate("暗色", "Dark");
    },
    icon: Moon,
  },
  {
    id: "system",
    get label() {
      return translate("跟随系统", "Follow system");
    },
    icon: Monitor,
  },
  {
    id: "custom",
    get label() {
      return translate("自定义", "Customize");
    },
    icon: Palette,
  },
] as const;
const colors = () => [
  [translate("鸢尾紫", "Iris"), "#7769b2"],
  [translate("湖水蓝", "Lake blue"), "#347fa0"],
  [translate("苔绿", "Moss green"), "#4f826c"],
  [translate("玫瑰", "Rose"), "#b25f7c"],
  [translate("琥珀", "Amber"), "#b78236"],
  [translate("石墨", "Graphite"), "#637084"],
];
export function Appearance() {
  const { settings, set } = useTheme();
  return (
    <section className="setting-section appearance-settings">
      <h2>{translate("外观", "Appearance")}</h2>
      <div
        className="theme-options"
        role="radiogroup"
        aria-label={translate("应用主题", "App theme")}
      >
        {modes.map(({ id, label, icon: Icon }) => (
          <UiButton
            type="button"
            key={id}
            role="radio"
            aria-checked={settings.mode === id}
            className={`theme-option ${settings.mode === id ? "selected" : ""}`}
            onClick={() => set({ mode: id as ThemeMode })}
          >
            <span className={`theme-preview preview-${id}`} aria-hidden="true">
              <i />
              <span>
                <b />
                <b />
                <b />
              </span>
            </span>
            <span className="theme-option-label">
              <Icon size={14} />
              {label}
              {settings.mode === id && <Check size={14} />}
            </span>
          </UiButton>
        ))}
      </div>
      {settings.mode === "custom" && (
        <div className="custom-theme-options">
          <div className="setting-row">
            <div>
              <strong>{translate("基础外观", "Base appearance")}</strong>
            </div>
            <Select
              label={translate("自定义主题基础外观", "Custom theme appearance")}
              value={settings.base}
              options={[
                { value: "light", label: translate("亮色", "Light") },
                { value: "dark", label: translate("暗色", "Dark") },
                { value: "system", label: translate("跟随系统", "Follow system") },
              ]}
              onValueChange={(base) => set({ base: base as ThemeBase })}
            />
          </div>
          <div className="setting-row">
            <div>
              <strong>{translate("主题色", "Accent color")}</strong>
            </div>
            <div className="accent-swatches">
              {colors().map(([label, color]) => (
                <UiButton
                  key={color}
                  type="button"
                  className="accent-swatch"
                  title={label}
                  aria-label={translate("{0}主题色", "{0} accent color", label)}
                  aria-pressed={settings.accent === color}
                  style={{ background: color }}
                  onClick={() => set({ accent: color })}
                >
                  {settings.accent === color && <Check size={13} />}
                </UiButton>
              ))}
              <label
                className="custom-color"
                title={translate("选择任意主题色", "Choose an accent color")}
              >
                <Palette size={15} />
                <UiInput
                  type="color"
                  aria-label={translate("自定义主题色", "Custom accent color")}
                  value={settings.accent}
                  onChange={(e) => set({ accent: e.target.value })}
                />
              </label>
            </div>
          </div>
          <UiButton
            type="button"
            className="text-button"
            onClick={() => set({ accent: defaultTheme.accent, base: defaultTheme.base })}
          >
            {translate("重置自定义配色", "Reset custom colors")}
          </UiButton>
        </div>
      )}
    </section>
  );
}
