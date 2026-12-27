import { useState } from "react";
import { Select } from "@lumo/ui/select";
import { parseLanguagePreference } from "@lumo/i18n";
import { setLanguagePreference, t, useLanguagePreference, useLocale } from "../lib/i18n";

export default function LanguageSetting() {
  const locale = useLocale();
  const preference = useLanguagePreference();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = t("界面语言", "Display language");
  const systemLabel = t("跟随系统", "Follow system");
  return (
    <section className="setting-section" aria-label={label}>
      <div className="setting-row">
        <div>
          <strong>{label}</strong>
          {failed && (
            <p role="alert">
              {t(
                "无法保存语言设置，请重试。",
                "Could not save your language preference. Try again.",
              )}
            </p>
          )}
        </div>
        <Select
          label={label}
          value={preference}
          options={[
            {
              value: "system",
              label:
                systemLabel +
                (preference === "system"
                  ? " · " + (locale === "zh-CN" ? "简体中文" : "English")
                  : ""),
            },
            { value: "zh-CN", label: "简体中文" },
            { value: "en", label: "English" },
          ]}
          disabled={saving}
          onValueChange={(value) => {
            setSaving(true);
            setFailed(false);
            void setLanguagePreference(parseLanguagePreference(value))
              .catch(() => setFailed(true))
              .finally(() => setSaving(false));
          }}
        />
      </div>
    </section>
  );
}
