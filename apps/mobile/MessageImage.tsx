import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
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

type Props = {
  sessionId: string;
  messageId: string;
  reference: string;
  attachment?: boolean;
  name?: string;
};
export function MessageImage({
  sessionId,
  messageId,
  reference,
  attachment = false,
  name = "图片",
}: Props) {
  const [thumbnail, setThumbnail] = useState("");
  const [large, setLarge] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const load = async (small: boolean, stamp: number) => {
    let offset = 0,
      data = "";
    for (let page = 0; page < 120; page++) {
      const result = await connection.request<{
        data: string;
        mime: string;
        nextOffset: number | null;
      }>("get_message_image", {
        sessionId,
        messageId,
        reference,
        attachment,
        thumbnail: small,
        offset,
      });
      if (stamp !== generation.current) return "";
      if (
        result.mime !== "image/png" ||
        typeof result.data !== "string" ||
        result.data.length > 196608
      )
        throw Error("图片数据无效");
      data += result.data;
      if (data.length > 24 * 1024 * 1024) throw Error("图片过大，无法预览");
      if (result.nextOffset === null) return `data:image/png;base64,${data}`;
      if (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset)
        throw Error("图片读取中断，请重试");
      offset = result.nextOffset;
    }
    throw Error("图片过大，无法预览");
  };
  const refresh = async () => {
    const stamp = ++generation.current;
    setError("");
    setBusy(true);
    try {
      const url = await load(true, stamp);
      if (stamp === generation.current) setThumbnail(url);
    } catch (e) {
      if (stamp === generation.current) setError((e as Error).message);
    } finally {
      if (stamp === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    void refresh();
    return () => {
      ++generation.current;
    };
  }, [sessionId, messageId, reference, attachment]);
  const preview = async () => {
    setOpen(true);
    if (large) return;
    const stamp = generation.current;
    setBusy(true);
    setError("");
    try {
      const url = await load(false, stamp);
      if (stamp === generation.current) setLarge(url);
    } catch (e) {
      if (stamp === generation.current) setError((e as Error).message);
    } finally {
      if (stamp === generation.current) setBusy(false);
    }
  };
  return (
    <View style={s.root}>
      {thumbnail ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看大图：${name}`}
          onPress={() => void preview()}
        >
          <Image
            source={{ uri: thumbnail }}
            accessibilityLabel={name}
            style={s.thumbnail}
            resizeMode="contain"
          />
        </Pressable>
      ) : busy ? (
        <View style={s.placeholder}>
          <ActivityIndicator color={colors.accent} accessibilityLabel="加载图片" />
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重新加载图片"
          onPress={() => void refresh()}
          style={s.placeholder}
        >
          <Ionicons name="image-outline" size={24} color={colors.muted} />
          <Text style={s.error}>{error || "点击加载图片"}</Text>
        </Pressable>
      )}
      {open && (
        <Modal
          visible
          transparent
          animationType="fade"
          onRequestClose={() => {
            setOpen(false);
            setLarge("");
          }}
        >
          <View style={s.modal} accessibilityViewIsModal>
            <View style={s.header}>
              <Text numberOfLines={1} style={s.title}>
                {name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭图片预览"
                onPress={() => {
                  setOpen(false);
                  setLarge("");
                }}
                style={s.close}
              >
                <Ionicons name="close" size={24} color={colors.text} />
              </Pressable>
            </View>
            {busy && <ActivityIndicator accessibilityLabel="加载大图" color={colors.accent} />}
            {!!error && (
              <Pressable accessibilityRole="button" onPress={() => void preview()}>
                <Text style={s.error}>{error} · 重试</Text>
              </Pressable>
            )}
            <ScrollView
              contentContainerStyle={s.imageBody}
              maximumZoomScale={4}
              minimumZoomScale={1}
              centerContent
            >
              <Image
                source={{ uri: large || thumbnail }}
                accessibilityLabel={`大图：${name}`}
                resizeMode="contain"
                style={s.large}
              />
            </ScrollView>
          </View>
        </Modal>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  root: { marginVertical: 8, alignSelf: "flex-start", maxWidth: "100%" },
  thumbnail: { width: 148, height: 104, borderRadius: 10, backgroundColor: colors.rail },
  placeholder: {
    width: 148,
    minHeight: 104,
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.rail,
    borderRadius: 10,
    padding: 8,
  },
  error: { fontSize: 12, color: colors.secondary, textAlign: "center", padding: 8 },
  modal: { flex: 1, backgroundColor: colors.surface, paddingTop: 40, paddingBottom: 24 },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  title: { flex: 1, color: colors.text, fontSize: 15 },
  close: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  imageBody: { flexGrow: 1, justifyContent: "center", alignItems: "center" },
  large: { width: "100%", height: 540 },
});
