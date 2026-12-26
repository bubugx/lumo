import type { LanguagePreference } from "@lumo/i18n";
import { localize } from "./mobile-copy";
import { setMobileLanguagePreference, useMobileLanguagePreference } from "./mobile-language";
import { PreferenceSelect } from "./PreferenceSelect";

export function LanguageSettings() {
  const preference = useMobileLanguagePreference();
  return (
    <PreferenceSelect<LanguagePreference>
      id="mobile-language"
      icon="language-outline"
      label={localize("界面语言", "Display language")}
      preference={preference}
      options={[
        { value: "system", label: localize("跟随系统", "Follow system") },
        { value: "zh-CN", label: "简体中文", language: "zh-CN" },
        { value: "en", label: "English", language: "en" },
      ]}
      onChange={(value) => void setMobileLanguagePreference(value)}
    />
  );
}
