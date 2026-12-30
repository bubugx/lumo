import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { connection } from "./connection";
import { ControlSwitch, Glass } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { connectionMessage, localize } from "./mobile-copy";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme } from "./mobile-theme";

export function MemberTeamSettings({
  deviceId,
  deviceName,
  enabled,
  connected,
}: {
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  connected: boolean;
}) {
  const styles = useMobileStyles();
  const { colors } = useMobileTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function setEnabled(next: boolean) {
    if (!connected || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await connection.requestToDevice(deviceId, "member_teams_set_enabled", { enabled: next });
    } catch (error) {
      setError(connectionMessage((error as Error).message));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Glass style={[styles.settingsCard, { marginBottom: 16 }]}>
      <View style={styles.settingsRow}>
        <Ionicons name="people-outline" size={21} color={colors.secondary} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.sheetOptionText}>
            {localize("团队协作（Beta）", "Team collaboration (Beta)")}
          </Text>
          <Text style={styles.smallMuted}>
            {localize("管理「{1}」上的团队任务", "Manage team tasks on {1}", deviceName)}
          </Text>
        </View>
        <ControlSwitch
          accessibilityLabel={localize("团队协作", "Team collaboration")}
          value={enabled}
          disabled={busy || !connected}
          onValueChange={(value) => void setEnabled(value)}
        />
      </View>
      {!!error && (
        <Text
          accessibilityRole="alert"
          style={[styles.smallMuted, { color: colors.danger, paddingHorizontal: 16 }]}
        >
          {error}
        </Text>
      )}
    </Glass>
  );
}
