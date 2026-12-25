import { FileDiff } from "./FileDiff";
import { ArtifactTextLink } from "./ArtifactViewer";
import React, { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { connection, type MobileSession } from "./connection";
import { colors } from "./mobile-theme";
type Message = MobileSession["messages"][number];
export function MessageChanges({ message, sessionId }: { message: Message; sessionId: string }) {
  const [expanded, setExpanded] = useState(false),
    [extra, setExtra] = useState<NonNullable<Message["fileChanges"]>>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [diff, setDiff] = useState("");
  const supportsDiff = connection.state.snapshot.capabilities?.includes("file_diff");
  const files = [...(message.fileChanges || []), ...extra];
  const changes = expanded ? files : (message.fileChanges || []).slice(0, 10);
  const count = message.fileChangeCount || message.fileChanges?.length || 0;
  if (!count || !["completed", "error", "cancelled"].includes(message.status || "")) return null;
  const loadMore = async () => {
    if (busy || files.length >= count) return;
    setBusy(true);
    setError("");
    try {
      const result = await connection.request<{ changes: NonNullable<Message["fileChanges"]> }>(
        "get_message_changes",
        { sessionId, messageId: message.id, offset: files.length },
      );
      if (!result.changes.length) throw Error("暂时无法读取其余文件");
      setExtra((value) => [...value, ...result.changes]);
      return result.changes;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remaining = count - changes.length;
  return (
    <View style={s.root} accessibilityLabel="文件变更">
      <View style={s.heading}>
        <Ionicons name="git-compare-outline" size={16} color={colors.secondary} />
        <Text style={s.title}>已变更 {count} 个文件</Text>
      </View>
      {changes.map((file, index) => (
        <View key={`${file.path}:${index}`} style={s.row}>
          <Ionicons
            name={file.status === "D" ? "trash-outline" : "document-text-outline"}
            size={15}
            color={colors.muted}
          />
          <View style={s.path}>
            {supportsDiff ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`查看变更 ${file.path}`}
                onPress={() => setDiff(file.path)}
                style={{ minHeight: 30, justifyContent: "center" }}
              >
                <Text style={s.hint}>{file.path}</Text>
              </Pressable>
            ) : (
              <ArtifactTextLink href={file.path}>{file.path}</ArtifactTextLink>
            )}
          </View>
          <Text accessibilityLabel={`新增 ${file.additions || 0} 行`} style={s.add}>
            +{file.additions || 0}
          </Text>
          <Text accessibilityLabel={`删除 ${file.deletions || 0} 行`} style={s.remove}>
            −{file.deletions || 0}
          </Text>
        </View>
      ))}
      {busy && <ActivityIndicator accessibilityLabel="加载文件变更" color={colors.accent} />}
      {!!error && <Text style={s.error}>{error}</Text>}
      {count > 10 && (
        <View style={s.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setExpanded(!expanded);
              if (!expanded) void loadMore();
            }}
            style={s.more}
            disabled={busy}
          >
            <Text style={s.hint}>
              {expanded ? "收起文件列表" : `展开其余 ${count - 10} 个文件`}
            </Text>
          </Pressable>
          {expanded && remaining > 0 && (
            <Pressable
              accessibilityRole="button"
              style={s.more}
              disabled={busy}
              onPress={() => void loadMore()}
            >
              <Text style={s.hint}>继续加载（剩余 {remaining} 个）</Text>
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
const s = StyleSheet.create({
  root: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    overflow: "hidden",
  },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    backgroundColor: colors.rail,
  },
  title: { fontSize: 13, fontWeight: "600", color: colors.text },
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
  more: { padding: 12, minHeight: 44, justifyContent: "center" },
  hint: { color: colors.secondary, fontSize: 12 },
  error: { color: colors.danger, padding: 12, fontSize: 12 },
});
