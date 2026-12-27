import { localize } from "./mobile-copy";
import {
  filePathParts,
  messageFilePreviewLimit,
  summarizeFileChanges,
} from "@lumo/protocol/message-files";
import { FileDiff } from "./FileDiff";
import { ArtifactTextLink } from "./ArtifactViewer";
import React, { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { FileTypeIcon } from "./FileTypeIcon";
import { connection, type MobileSession } from "./connection";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
type Message = MobileSession["messages"][number];
type ChangeListProps = { message: Message; sessionId: string };

export function MessageChanges({ message, sessionId }: ChangeListProps) {
  const count = message.fileChangeCount ?? message.fileChanges?.length ?? 0;
  if (!count || !["completed", "error", "cancelled"].includes(message.status || "")) return null;
  // Additional pages and the open diff belong to this snapshot's file list.
  const key = JSON.stringify([
    connection.state.activeDeviceId,
    sessionId,
    message.id,
    count,
    message.fileChanges,
  ]);
  return <ChangeList key={key} message={message} sessionId={sessionId} count={count} />;
}

function ChangeList({ message, sessionId, count }: ChangeListProps & { count: number }) {
  const { colors } = useMobileTheme();
  const s = useStyles();
  const [expanded, setExpanded] = useState(false),
    [extra, setExtra] = useState<NonNullable<Message["fileChanges"]>>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [diff, setDiff] = useState("");
  const supportsDiff = connection.state.snapshot.capabilities?.includes("file_diff");
  const files = [...(message.fileChanges || []), ...extra];
  const changes = expanded ? files : files.slice(0, messageFilePreviewLimit);
  const totals =
    message.fileChangeSummary ?? (files.length === count ? summarizeFileChanges(files) : undefined);
  const loadMore = async () => {
    if (busy || files.length >= count) return;
    setBusy(true);
    setError("");
    try {
      const result = await connection.request<{
        changes: NonNullable<Message["fileChanges"]>;
        total?: number;
      }>("get_message_changes", { sessionId, messageId: message.id, offset: files.length });
      if (!result.changes.length)
        throw Error(localize("暂时无法读取其余文件", "Could not load the remaining files"));
      if (
        (result.total !== undefined && result.total !== count) ||
        files.length + result.changes.length > count
      )
        throw Error(
          localize(
            "文件变更已更新，请刷新后重试。",
            "File changes were updated. Refresh and retry.",
          ),
        );
      setExtra((value) => [...value, ...result.changes]);
      return result.changes;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remaining = count - changes.length;
  const toggleLabel = expanded
    ? localize("收起文件列表", "Collapse file list")
    : localize("再显示 {1} 个文件", "Show {1} more files", remaining);
  return (
    <View style={s.root} accessibilityLabel={localize("文件变更", "File changes")}>
      <View style={s.heading}>
        <View style={s.summary}>
          <View style={s.symbol}>
            <Ionicons name="git-compare-outline" size={18} color={colors.secondary} />
          </View>
          <View>
            <Text style={s.title}>{localize("已编辑 {1} 个文件", "Files edited: {1}", count)}</Text>
            {totals && (
              <View style={s.totals}>
                <Text style={s.add}>+{totals.additions}</Text>
                <Text style={s.remove}>−{totals.deletions}</Text>
              </View>
            )}
          </View>
        </View>
        {supportsDiff && !!files[0] && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setDiff(files[0].path)}
            style={s.review}
          >
            <Text style={s.title}>{localize("查看变更", "View changes")}</Text>
          </Pressable>
        )}
      </View>
      {changes.map((file, index) => {
        const { directory, name } = filePathParts(file.path);
        return (
          <View key={`${file.path}:${index}`} style={s.row}>
            <FileTypeIcon path={file.path} size={16} />
            <View style={s.path}>
              {supportsDiff ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={localize("查看变更 {1}", "View changes to {1}", file.path)}
                  onPress={() => setDiff(file.path)}
                  style={{ minHeight: 30, justifyContent: "center" }}
                >
                  <Text numberOfLines={1} style={s.hint}>
                    {directory}
                    <Text style={s.name}>{name}</Text>
                  </Text>
                </Pressable>
              ) : (
                <ArtifactTextLink href={file.path}>{file.path}</ArtifactTextLink>
              )}
            </View>
            {typeof file.additions === "number" && (
              <Text
                accessibilityLabel={localize("新增 {1} 行", "Lines added: {1}", file.additions)}
                style={s.add}
              >
                +{file.additions}
              </Text>
            )}
            {typeof file.deletions === "number" && (
              <Text
                accessibilityLabel={localize("删除 {1} 行", "Lines removed: {1}", file.deletions)}
                style={s.remove}
              >
                −{file.deletions}
              </Text>
            )}
          </View>
        );
      })}
      {busy && (
        <ActivityIndicator
          accessibilityLabel={localize("加载文件变更", "Load file changes")}
          color={colors.accent}
        />
      )}
      {!!error && <Text style={s.error}>{error}</Text>}
      {count > messageFilePreviewLimit && (
        <View style={s.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            accessibilityState={{ expanded }}
            onPress={() => {
              setExpanded(!expanded);
              if (!expanded && files.length < count && !extra.length) void loadMore();
            }}
            style={s.more}
            disabled={busy}
          >
            <Text style={s.hint}>{toggleLabel}</Text>
            <Ionicons
              name={expanded ? "chevron-down" : "chevron-forward"}
              size={14}
              color={colors.muted}
            />
          </Pressable>
          {expanded && remaining > 0 && (
            <Pressable
              accessibilityRole="button"
              style={s.more}
              disabled={busy}
              onPress={() => void loadMore()}
            >
              <Text style={s.hint}>
                {localize("继续加载（剩余 {1} 个）", "Load more ({1} remaining)", remaining)}
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {!!diff && (
        <FileDiff
          sessionId={sessionId}
          messageId={message.id}
          path={diff}
          files={files}
          fileCount={count}
          filesLoading={busy}
          filesError={error}
          onLoadMore={loadMore}
          onSelect={setDiff}
          onClose={() => setDiff("")}
        />
      )}
    </View>
  );
}
const useStyles = createThemedStyles(({ colors }) => ({
  root: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    overflow: "hidden",
  },
  heading: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    padding: 12,
    backgroundColor: colors.canvas,
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  summary: { flexDirection: "row", gap: 8, alignItems: "center" },
  symbol: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: colors.hover,
    alignItems: "center",
    justifyContent: "center",
  },
  totals: { flexDirection: "row", gap: 6, marginTop: 3 },
  review: {
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    minHeight: 36,
    justifyContent: "center",
  },
  title: { fontSize: 13, fontWeight: "600", color: colors.text },
  name: { color: colors.text, fontWeight: "500" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  path: { flex: 1, minWidth: 0, color: colors.secondary, fontSize: 12, lineHeight: 18 },
  add: { fontSize: 12, color: colors.mint, fontVariant: ["tabular-nums"] },
  remove: { fontSize: 12, color: colors.danger, fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", flexWrap: "wrap" },
  more: {
    padding: 12,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    justifyContent: "center",
  },
  hint: { color: colors.secondary, fontSize: 12 },
  error: { color: colors.danger, padding: 12, fontSize: 12 },
}));
