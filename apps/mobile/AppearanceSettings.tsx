import { localize } from "./mobile-copy";
import { useMobileTheme, type ThemePreference } from "./mobile-theme";
import { PreferenceSelect } from "./PreferenceSelect";

export function AppearanceSettings() {
  const { preference, setPreference } = useMobileTheme();
  return (
    <PreferenceSelect<ThemePreference>
      id="mobile-appearance"
      icon="contrast-outline"
      label={localize("外观", "Appearance")}
      preference={preference}
      options={[
        { value: "system", label: localize("跟随系统", "Follow system") },
        { value: "light", label: localize("浅色", "Light") },
        { value: "dark", label: localize("深色", "Dark") },
      ]}
      onChange={setPreference}
    />
  );
}
