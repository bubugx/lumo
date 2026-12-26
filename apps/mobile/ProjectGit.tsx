import { localize } from "./mobile-copy";
import React, { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { connection } from "./connection";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";

type GitInfo = { repository: boolean; branch?: string; worktree?: string };
export function ProjectGit({ sessionId, deviceId }: { sessionId: string; deviceId?: string }) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const [expanded, setExpanded] = useState(false);
  const [info, setInfo] = useState<GitInfo>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setInfo(undefined);
    setError("");
    connection.request<GitInfo>("get_project_git", { sessionId }).then(
      (value) => {
        if (active) setInfo(value);
      },
      (reason) => {
        if (active) setError(String(reason.message || reason));
      },
    );
    return () => {
      active = false;
    };
  }, [expanded, deviceId, sessionId]);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={localize("项目 Git", "Project Git")}
        accessibilityState={{ expanded }}
        style={styles.sheetOption}
        onPress={() => setExpanded((value) => !value)}
      >
        <Ionicons name="git-branch-outline" size={20} color={colors.secondary} />
        <Text style={styles.sheetOptionText}>{localize("项目 Git", "Project Git")}</Text>
        <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.muted} />
      </Pressable>
      {expanded && (
        <View style={{ paddingHorizontal: 14, paddingBottom: 10, gap: 4 }}>
          <Text selectable style={styles.glassMenuDetail}>
            {error ||
              (info
                ? info.repository
                  ? localize(
                      "分支 · {1}",
                      "Branch · {1}",
                      info.branch || localize("未知", "Unknown"),
                    )
                  : localize("当前项目未使用 Git", "This project does not use Git")
                : localize("正在读取 Git 信息…", "Loading Git information…"))}
          </Text>
          {!!info?.worktree && (
            <Text selectable style={styles.glassMenuDetail}>
              {localize("工作树 ·", "Worktree ·")} {info.worktree}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
