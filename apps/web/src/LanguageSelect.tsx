import { Globe } from "lucide-react";
import type { LanguagePreference } from "@lumo/i18n";
import {
  setWebsiteLanguagePreference,
  useWebsiteLanguage,
  useWebsiteLanguagePreference,
} from "./language";

export default function LanguageSelect() {
  const { t } = useWebsiteLanguage();
  const preference = useWebsiteLanguagePreference();
  const label = t("网站语言", "Website language");
  return (
    <label className="site-language" title={label}>
      <Globe size={19} aria-hidden="true" />
      <select
        aria-label={label}
        value={preference}
        onChange={(event) => setWebsiteLanguagePreference(event.target.value as LanguagePreference)}
      >
        <option value="system">{t("跟随系统", "System default")}</option>
        <option value="zh-CN" lang="zh-CN">
          简体中文
        </option>
        <option value="en" lang="en">
          English
        </option>
      </select>
    </label>
  );
}
