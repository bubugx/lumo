import { Button } from "@lumo/ui";
import { useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import { setCollaborationEnabled, useTeamCollaboration } from "../lib/team-collaboration";

export function TeamCollaborationSetting() {
  const enabled = useTeamCollaboration((state) => state.snapshot.enabled);
  const loaded = useTeamCollaboration((state) => state.loaded);
  const notify = useHub((state) => state.notify);
  const [busy, setBusy] = useState(false);
  if (!desktop) return null;
  async function toggle() {
    setBusy(true);
    try {
      await setCollaborationEnabled(!enabled);
    } catch (error) {
      notify(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="setting-section" aria-labelledby="collaboration-setting-heading">
      <h2 id="collaboration-setting-heading">{t("协作", "Collaboration")}</h2>
      <div className="setting-row">
        <div>
          <strong id="team-collaboration-label">{t("团队协作", "Team collaboration")}</strong>{" "}
          <span className="badge">Beta</span>
          <p id="team-collaboration-description">
            {t(
              "团队协作处于测试阶段。开启后可邀请成员、分派任务和验收交付。关闭会暂停同步并保留团队记录。",
              "Team collaboration is in beta. Invite members, assign tasks, and review deliveries. Turning it off pauses sync and keeps team records.",
            )}
          </p>
        </div>
        <Button
          role="switch"
          aria-labelledby="team-collaboration-label"
          aria-describedby="team-collaboration-description"
          aria-checked={enabled}
          aria-busy={busy}
          disabled={!loaded || busy}
          className={`toggle${enabled ? " on" : ""}`}
          onClick={() => void toggle()}
        >
          <span />
        </Button>
      </div>
    </section>
  );
}
