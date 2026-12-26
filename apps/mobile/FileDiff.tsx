import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Ionicons from "./MobileIcon";
import { connection } from "./connection";
import { colors } from "./mobile-theme";
import { FilePreviewNavigation, FilePreviewSurface, filePreviewStyles } from "./FilePreviewChrome";

type DiffPage = { text: string; nextOffset: number | null };
type DiffTarget = { sessionId: string; messageId: string; path: string };

export function FileDiff({
  sessionId,
  messageId,
  path,
  files,
  fileCount,
  filesLoading,
  filesError,
  onLoadMore,
  onSelect,
  onClose,
}: DiffTarget & {
  files: { path: string; status: string }[];
  fileCount: number;
  filesLoading: boolean;
  filesError: string;
  onLoadMore: () => Promise<{ path: string }[] | undefined>;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [showFiles, setShowFiles] = useState(false);
  const [reload, setReload] = useState(0);
  const navigation = useRef(0);
  const index = files.findIndex((file) => file.path === path);
  const remaining = fileCount - files.length;
  const canSwitch = fileCount > 1;
  const close = () => {
    navigation.current++;
    onClose();
  };
  const select = (next: string) => {
    navigation.current++;
    onSelect(next);
    setShowFiles(false);
  };
  const toggleFiles = () => {
    navigation.current++;
    setShowFiles(!showFiles);
    if (!showFiles && remaining > 0 && !filesError) void onLoadMore();
  };
  const step = async (direction: -1 | 1) => {
    const next = index + direction;
    if (index < 0 || next < 0 || next >= fileCount) return;
    if (files[next]) {
      select(files[next].path);
      return;
    }
    if (filesLoading) return;
    const request = ++navigation.current;
    const loaded = await onLoadMore();
    if (navigation.current !== request) return;
    if (loaded?.[0]) select(loaded[0].path);
    else setShowFiles(true);
  };
  return (
    <Modal
      visible
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={showFiles ? toggleFiles : close}
    >
      <FilePreviewSurface testID="mobile-file-diff">
        <View style={s.header} testID="mobile-file-diff-header">
          <Text numberOfLines={1} style={[s.text, { flex: 1 }]}>
            {canSwitch ? path.split(/[\\/]/).pop() : path}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新文件差异"
            onPress={() => {
              navigation.current++;
              setReload((value) => value + 1);
            }}
            style={s.action}
          >
            <Ionicons name="refresh-outline" size={21} color={colors.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭文件差异"
            onPress={close}
            style={s.action}
          >
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        {canSwitch && (
          <FilePreviewNavigation
            title="变更文件"
            listLabel="切换变更文件"
            fileLabel="变更文件"
            icon="git-compare-outline"
            index={index}
            count={fileCount}
            expanded={showFiles}
            nextDisabled={filesLoading && index + 1 >= files.length}
            onToggle={toggleFiles}
            onStep={(direction) => void step(direction)}
          />
        )}
        {showFiles && (
          <ScrollView
            style={s.body}
            contentContainerStyle={s.fileList}
            accessibilityLabel="变更文件列表"
          >
            {files.map((file) => {
              const selected = file.path === path;
              const parts = file.path.split(/[\\/]/);
              const name = parts.pop();
              return (
                <Pressable
                  key={file.path}
                  accessibilityRole="button"
                  accessibilityLabel={`查看变更 ${file.path}`}
                  accessibilityState={{ selected }}
                  aria-current={selected ? "true" : undefined}
                  onPress={() => select(file.path)}
                  style={({ pressed }) => [
                    s.fileRow,
                    pressed && s.highlight,
                    selected && s.selected,
                  ]}
                >
                  <Ionicons
                    name={file.status === "D" ? "trash-outline" : "document-text-outline"}
                    size={18}
                    color={selected ? colors.accent : colors.secondary}
                  />
                  <View style={s.fileLabel}>
                    <Text numberOfLines={1} style={s.title}>
                      {name}
                    </Text>
                    {parts.length > 0 && (
                      <Text numberOfLines={2} style={s.context}>
                        {parts.join("/")}
                      </Text>
                    )}
                  </View>
                  {selected && <Ionicons name="checkmark" size={20} color={colors.accent} />}
                </Pressable>
              );
            })}
            {!!filesError && <Text style={[s.note, { color: colors.danger }]}>{filesError}</Text>}
            {filesLoading ? (
              <ActivityIndicator accessibilityLabel="加载其余变更文件" color={colors.accent} />
            ) : remaining > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void onLoadMore()}
                style={s.button}
              >
                <Text style={s.context}>
                  {filesError ? "重试加载文件" : `继续加载（剩余 ${remaining} 个）`}
                </Text>
              </Pressable>
            ) : null}
          </ScrollView>
        )}
        <View style={showFiles ? s.hidden : s.body} testID="mobile-file-diff-content">
          <DiffContent
            key={`${reload}:${path}`}
            sessionId={sessionId}
            messageId={messageId}
            path={path}
          />
        </View>
      </FilePreviewSurface>
    </Modal>
  );
}

function DiffContent({ sessionId, messageId, path }: DiffTarget) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<DiffPage>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setPage(undefined);
    setError("");
    connection.request<DiffPage>("get_message_diff", { sessionId, messageId, path, offset }).then(
      (value) => {
        if (current) setPage(value);
      },
      (reason) => {
        if (current) setError(String(reason.message || reason));
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId, messageId, path, offset, attempt]);
  return error ? (
    <Pressable accessibilityRole="button" onPress={() => setAttempt((n) => n + 1)} style={s.button}>
      <Text style={s.note}>{error} · 重试</Text>
    </Pressable>
  ) : !page ? (
    <ActivityIndicator accessibilityLabel="读取文件差异" color={colors.secondary} />
  ) : (
    <>
      <ScrollView key={offset} style={s.body}>
        <Text style={s.note} selectable>
          {page.text
            ? page.text.split(/(?<=\n)/).map((line, index) => (
                <Text
                  key={index}
                  style={[
                    s.line,
                    {
                      color: line.startsWith("+")
                        ? colors.mint
                        : line.startsWith("-")
                          ? colors.danger
                          : colors.text,
                    },
                  ]}
                >
                  {line}
                </Text>
              ))
            : "当前没有可显示的 Git 文本差异。"}
        </Text>
      </ScrollView>
      {(offset > 0 || page.nextOffset !== null) && (
        <View style={s.pagination}>
          {offset > 0 && (
            <Pressable accessibilityRole="button" onPress={() => setOffset(0)} style={s.button}>
              <Text style={s.context}>回到开头</Text>
            </Pressable>
          )}
          {page.nextOffset !== null && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setOffset(page.nextOffset!)}
              style={s.button}
            >
              <Text style={s.context}>下一段</Text>
            </Pressable>
          )}
        </View>
      )}
    </>
  );
}
const s = StyleSheet.create({
  ...filePreviewStyles,
  pagination: {
    ...filePreviewStyles.header,
    minHeight: 44,
    borderBottomWidth: 0,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  fileLabel: { flex: 1, minWidth: 0, gap: 3 },
  body: { flex: 1 },
  hidden: { display: "none" },
  fileList: { padding: 12, gap: 4 },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 10,
    borderRadius: 8,
  },
  highlight: { backgroundColor: colors.hover },
  selected: { backgroundColor: colors.brandSoft },
  button: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  title: { fontSize: 15, color: colors.text },
  context: { fontSize: 12, color: colors.secondary },
  note: { fontSize: 13, color: colors.secondary, paddingVertical: 6, paddingHorizontal: 4 },
  line: { fontSize: 12, fontFamily: "monospace", lineHeight: 20 },
});
