import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  decodeTeamChatFile,
  teamChatFilePreviewKind,
  type TeamChatFile,
} from "@lumo/protocol/team-chat";
import { FilePreviewSurface, useFilePreviewStyles } from "./FilePreviewChrome";
import { NavigationModal } from "./NavigationModal";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { connectionMessage, localize } from "./mobile-copy";
import { useMobileTheme } from "./mobile-theme";

export function TeamChatFilePreview({
  file,
  sizeLabel,
  read,
  attachedImage,
  connected,
  saving,
  downloadError,
  onDownload,
  onClose,
}: {
  file: TeamChatFile;
  sizeLabel: string;
  read: () => Promise<string>;
  attachedImage?: string;
  connected: boolean;
  saving: boolean;
  downloadError: string;
  onDownload: (data?: string) => void;
  onClose: () => void;
}) {
  const { colors } = useMobileTheme();
  const chrome = useFilePreviewStyles();
  const kind = teamChatFilePreviewKind(file);
  const supported =
    kind !== "unsupported" &&
    (kind !== "pdf" || (Platform.OS === "web" && navigator.pdfViewerEnabled === true));
  const [asset, setAsset] = useState<{ encoded: string; text?: string; pdf?: Blob }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!supported) return;
    setError("");
    if (attachedImage) {
      setAsset({ encoded: attachedImage });
      return;
    }
    if (!connected) return;
    let live = true;
    void read()
      .then((encoded) => {
        if (!live) return;
        if (kind === "text") {
          setAsset({ encoded, text: new TextDecoder().decode(decodeTeamChatFile(encoded)) });
        } else if (kind === "pdf") {
          const bytes = decodeTeamChatFile(encoded);
          if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-")
            throw Error(localize("无法读取 PDF", "Could not read PDF"));
          setAsset({ encoded, pdf: new Blob([bytes], { type: "application/pdf" }) });
        } else {
          setAsset({ encoded });
        }
      })
      .catch((reason) => {
        if (live)
          setError(connectionMessage(reason instanceof Error ? reason.message : String(reason)));
      });
    return () => {
      live = false;
    };
  }, [read, supported, kind, attachedImage, connected, retry]);
  return (
    <NavigationModal visible animationType="fade" onRequestClose={onClose}>
      <FilePreviewSurface accessibilityViewIsModal>
        <View style={chrome.header}>
          <Text accessibilityRole="header" numberOfLines={1} style={[chrome.text, styles.title]}>
            {file.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("下载 {1}", "Download {1}", file.name)}
            disabled={!connected || saving}
            onPress={() => onDownload(asset?.encoded)}
            style={chrome.action}
          >
            {saving ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Ionicons name="download-outline" size={22} color={colors.text} />
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("关闭附件预览", "Close attachment preview")}
            onPress={onClose}
            style={chrome.action}
          >
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
        </View>
        {!!downloadError && (
          <Text accessibilityRole="alert" style={[styles.downloadError, { color: colors.danger }]}>
            {downloadError}
          </Text>
        )}
        {!supported ? (
          <View style={styles.status}>
            <Ionicons name="document-outline" size={36} color={colors.muted} />
            <Text style={[chrome.text, styles.center]}>{sizeLabel}</Text>
            <Text style={[chrome.text, styles.center]}>
              {localize("此格式暂不支持在线预览。", "This format does not support inline preview.")}
            </Text>
          </View>
        ) : error || (!connected && !asset) ? (
          <View style={styles.status}>
            <Text accessibilityRole="alert" style={[chrome.text, styles.center]}>
              {error ||
                localize(
                  "电脑未连接，重连后可继续预览。",
                  "Reconnect the computer to continue previewing.",
                )}
            </Text>
            {connected && (
              <Pressable
                accessibilityRole="button"
                style={chrome.action}
                onPress={() => setRetry((value) => value + 1)}
              >
                <Text style={chrome.text}>{localize("重试", "Retry")}</Text>
              </Pressable>
            )}
          </View>
        ) : !asset ? (
          <View style={styles.status}>
            <ActivityIndicator
              accessibilityLabel={localize("加载文件预览", "Loading file preview")}
              color={colors.accent}
            />
          </View>
        ) : kind === "image" ? (
          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.zoom}
            centerContent
            maximumZoomScale={4}
          >
            <Image
              key={retry}
              accessibilityLabel={file.name}
              source={{ uri: `data:${file.mime};base64,${asset.encoded}` }}
              resizeMode="contain"
              style={styles.image}
              onError={() => setError(localize("无法读取图片", "Could not read image"))}
            />
          </ScrollView>
        ) : asset.pdf ? (
          <PdfFrame title={file.name} file={asset.pdf} />
        ) : (
          <ScrollView style={styles.body} contentContainerStyle={styles.text}>
            <Text selectable style={chrome.text}>
              {asset.text}
            </Text>
          </ScrollView>
        )}
      </FilePreviewSurface>
    </NavigationModal>
  );
}

function PdfFrame({ title, file }: { title: string; file: Blob }) {
  const [source, setSource] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    source && <iframe title={title} src={source} style={{ border: 0, width: "100%", flex: 1 }} />
  );
}

const styles = StyleSheet.create({
  title: { flex: 1, minWidth: 0, fontWeight: "600" },
  downloadError: { paddingHorizontal: 16, paddingVertical: 8, fontSize: 13 },
  body: { flex: 1 },
  status: { flex: 1, justifyContent: "center", alignItems: "center", gap: 8, padding: 20 },
  center: { textAlign: "center" },
  text: { padding: 16 },
  zoom: { flexGrow: 1, justifyContent: "center" },
  image: { width: "100%", height: "100%", minHeight: 220 },
});
