import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { Monitor, Moon, Palette, Sun, Check } from "lucide-react";
import { defaultTheme, useTheme, type ThemeMode, type ThemeBase } from "../lib/theme";
import { Select } from "./Select";
const modes = [
  { id: "light", label: "亮色", icon: Sun },
  { id: "dark", label: "暗色", icon: Moon },
  { id: "system", label: "跟随系统", icon: Monitor },
  { id: "custom", label: "自定义", icon: Palette },
] as const;
const colors = [
  ["鸢尾紫", "#7769b2"],
  ["湖水蓝", "#347fa0"],
  ["苔绿", "#4f826c"],
  ["玫瑰", "#b25f7c"],
  ["琥珀", "#b78236"],
  ["石墨", "#637084"],
];
export function Appearance() {
  const { settings, set } = useTheme();
  return (
    <section className="setting-section appearance-settings">
      <h2>外观</h2>
      <div className="theme-options" role="radiogroup" aria-label="应用主题">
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
      <div className="setting-row">
        <div>
          <strong>动态效果</strong>
          <p>减少界面、插件与滚动的动态效果，保留完整操作反馈。</p>
        </div>
        <Select
          label="动态效果"
          value={settings.motion}
          options={[
            { value: "system", label: "跟随系统" },
            { value: "reduce", label: "减少动态效果" },
          ]}
          onValueChange={(motion) => set({ motion: motion as "system" | "reduce" })}
        />
      </div>
      {settings.mode === "custom" && (
        <div className="custom-theme-options">
          <div className="setting-row">
            <div>
              <strong>基础外观</strong>
              <p>自定义主题色也可以搭配暗色或跟随系统。</p>
            </div>
            <Select
              label="自定义主题基础外观"
              value={settings.base}
              options={[
                { value: "light", label: "亮色" },
                { value: "dark", label: "暗色" },
                { value: "system", label: "跟随系统" },
              ]}
              onValueChange={(base) => set({ base: base as ThemeBase })}
            />
          </div>
          <div className="setting-row">
            <div>
              <strong>主题色</strong>
              <p>应用到导航、选中状态和主要操作。</p>
            </div>
            <div className="accent-swatches">
              {colors.map(([label, color]) => (
                <UiButton
                  key={color}
                  type="button"
                  className="accent-swatch"
                  title={label}
                  aria-label={`${label}主题色`}
                  aria-pressed={settings.accent === color}
                  style={{ background: color }}
                  onClick={() => set({ accent: color })}
                >
                  {settings.accent === color && <Check size={13} />}
                </UiButton>
              ))}
              <label className="custom-color" title="选择任意主题色">
                <Palette size={15} />
                <UiInput
                  type="color"
                  aria-label="自定义主题色"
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
            重置自定义配色
          </UiButton>
        </div>
      )}
    </section>
  );
}
