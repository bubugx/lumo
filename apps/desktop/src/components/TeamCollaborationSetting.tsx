import { Button } from "@lumo/ui";
import { useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import {
  setCollaborationEnabled,
  teamsWithAccess,
  useTeamCollaboration,
} from "../lib/team-collaboration";
import { TeamMembershipDialog, type TeamMembershipAction } from "./TeamMembershipDialog";

export function TeamCollaborationSetting() {
  const snapshot = useTeamCollaboration((state) => state.snapshot);
  const { enabled } = snapshot;
  const needsTeam = enabled && !teamsWithAccess(snapshot).length;
  const [membership, setMembership] = useState<TeamMembershipAction>();
  const loaded = useTeamCollaboration((state) => state.loaded);
  const notify = useHub((state) => state.notify);
  const [busy, setBusy] = useState(false);
  if (!desktop) return null;
  async function toggle() {
    setBusy(true);
    try {
      await setCollaborationEnabled(!enabled);
      if (enabled) setMembership(undefined);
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
      {needsTeam && (
        <div className="setting-row">
          <div>
            <strong>{t("创建或加入团队", "Create or join a team")}</strong>
            <p>
              {t(
                "加入团队后，可在侧栏打开团队管理。",
                "Team management appears in the sidebar once you join a team.",
              )}
            </p>
          </div>
          <div className="modal-actions">
            <Button onClick={() => setMembership("create-team")}>
              {t("创建团队", "Create team")}
            </Button>
            <Button onClick={() => setMembership("join")}>{t("加入团队", "Join team")}</Button>
          </div>
        </div>
      )}
      {enabled && membership && (
        <TeamMembershipDialog
          key={membership}
          action={membership}
          profile={snapshot.profile}
          onClose={() => setMembership(undefined)}
        />
      )}
    </section>
  );
}
