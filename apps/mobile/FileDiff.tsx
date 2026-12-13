import React, { useEffect, useState } from "react";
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

type DiffPage = { text: string; nextOffset: number | null };
export function FileDiff({
  sessionId,
  messageId,
  path,
  onClose,
}: {
  sessionId: string;
  messageId: string;
  path: string;
  onClose: () => void;
}) {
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
  return (
    <Modal visible onRequestClose={onClose}>
      <View style={s.modal}>
        <View style={s.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={2} style={s.title}>
              {path}
            </Text>
            <Text style={s.note}>当前工作区与 Git HEAD 的差异</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭文件差异"
            onPress={onClose}
            style={s.button}
          >
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        {error ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setAttempt((n) => n + 1)}
            style={s.button}
          >
            <Text style={s.note}>{error} · 重试</Text>
          </Pressable>
        ) : !page ? (
          <ActivityIndicator accessibilityLabel="读取文件差异" color={colors.secondary} />
        ) : (
          <>
            <ScrollView key={offset} style={{ flex: 1 }}>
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
            <View style={s.header}>
              {offset > 0 && (
                <Pressable accessibilityRole="button" onPress={() => setOffset(0)} style={s.button}>
                  <Text>回到开头</Text>
                </Pressable>
              )}
              {page.nextOffset !== null && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setOffset(page.nextOffset!)}
                  style={s.button}
                >
                  <Text>下一段</Text>
                </Pressable>
              )}
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}
const s = StyleSheet.create({
  modal: { flex: 1, paddingTop: 44, paddingBottom: 20, backgroundColor: colors.surface },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderColor: colors.border,
  },
  button: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  title: { fontSize: 15, color: colors.text },
  note: { fontSize: 13, color: colors.secondary, paddingVertical: 6, paddingHorizontal: 4 },
  line: { fontSize: 12, fontFamily: "monospace", lineHeight: 20 },
});
