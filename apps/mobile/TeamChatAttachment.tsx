import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, StyleSheet, Text, View } from "react-native";
import { teamChatImageTypes, type TeamChatFile } from "@lumo/protocol/team-chat";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { connectionMessage, localize } from "./mobile-copy";
import { useMobileLocale } from "./mobile-language";
import { useMobileTheme } from "./mobile-theme";
import { TeamChatFilePreview } from "./TeamChatFilePreview";
import { readTeamChatFile, saveTeamChatFile } from "./team-chat";

export function TeamChatAttachment({
  deviceId,
  teamId,
  messageId,
  index,
  taskId,
  file,
  confirmed,
  connected,
  nearViewport,
  onDownloadError,
}: {
  deviceId: string;
  teamId: string;
  messageId: string;
  index: number;
  taskId?: string;
  file: TeamChatFile;
  confirmed: boolean;
  connected: boolean;
  nearViewport: boolean;
  onDownloadError: (error: string) => void;
}) {
  const { colors } = useMobileTheme();
  const locale = useMobileLocale();
  const previewable = teamChatImageTypes.includes(file.mime);
  const showPreview = confirmed && previewable;
  const [data, setData] = useState<string>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [availableWidth, setAvailableWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const downloadPending = useRef(false);
  const requesting = useRef<Promise<string>>(undefined);
  const read = useCallback(() => {
    requesting.current ??= readTeamChatFile(deviceId, teamId, messageId, index, taskId).finally(
      () => {
        requesting.current = undefined;
      },
    );
    return requesting.current;
  }, [deviceId, teamId, messageId, index, taskId]);
  const imageUri = (encoded: string) => `data:${file.mime};base64,${encoded}`;

  useEffect(() => {
    if (!showPreview || !nearViewport) {
      // Keep the measured height while releasing the off-screen image.
      setData(undefined);
      return;
    }
    if (!connected) return;
    let active = true;
    setFailed(false);
    const fail = () => {
      if (active) {
        setData(undefined);
        setFailed(true);
      }
    };
    void read()
      .then((encoded) => {
        if (!active) return;
        Image.getSize(
          `data:${file.mime};base64,${encoded}`,
          (width, height) => {
            if (!active) return;
            if (width <= 0 || height <= 0) {
              fail();
              return;
            }
            setSize({ width, height });
            setData(encoded);
          },
          fail,
        );
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [showPreview, nearViewport, connected, read, file.mime, retry]);

  async function download(encoded?: string) {
    if (!confirmed || !connected || downloadPending.current) return;
    downloadPending.current = true;
    setSaving(true);
    if (open) setDownloadError("");
    else onDownloadError("");
    try {
      await saveTeamChatFile(encoded ?? data ?? (await read()), file);
    } catch (error) {
      const message = connectionMessage(error instanceof Error ? error.message : String(error));
      if (open) setDownloadError(message);
      else onDownloadError(message);
    } finally {
      downloadPending.current = false;
      setSaving(false);
    }
  }

  const imageWidth =
    size && availableWidth
      ? Math.min(availableWidth, size.width, (230 * size.width) / size.height)
      : 0;
  const imageHeight =
    size && imageWidth ? Math.round((imageWidth * size.height) / size.width) : 104;
  const fileSize = Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    file.size < 1024 ? file.size : file.size / 1024,
  );
  const sizeLabel = `${fileSize} ${file.size < 1024 ? "B" : "KB"}`;
  return (
    <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      {showPreview && (
        <View
          testID="mobile-team-image-preview"
          style={[styles.preview, { height: imageHeight }]}
          onLayout={({ nativeEvent }) => setAvailableWidth(nativeEvent.layout.width)}
        >
          {data && imageWidth ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("查看大图 {1}", "View full-size image {1}", file.name)}
              style={styles.imageTrigger}
              onPress={() => setOpen(true)}
            >
              <Image
                accessibilityLabel={file.name}
                source={{ uri: imageUri(data) }}
                resizeMode="contain"
                style={{ width: imageWidth, height: imageHeight }}
                onError={() => {
                  setData(undefined);
                  setFailed(true);
                }}
              />
            </Pressable>
          ) : failed && nearViewport ? (
            <Pressable
              accessibilityRole="button"
              disabled={!connected}
              style={styles.retry}
              onPress={() => setRetry((previous) => previous + 1)}
            >
              <Ionicons name="refresh-outline" size={16} color={colors.secondary} />
              <Text style={{ color: colors.secondary }}>
                {localize("重新加载图片", "Reload image")}
              </Text>
            </Pressable>
          ) : connected && nearViewport ? (
            <ActivityIndicator
              size="small"
              color={colors.accent}
              accessibilityLabel={localize("加载图片", "Loading image")}
            />
          ) : null}
        </View>
      )}
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("预览 {1}", "Preview {1}", file.name)}
          disabled={!confirmed}
          onPress={() => setOpen(true)}
          style={styles.fileTrigger}
        >
          <Ionicons
            name={previewable ? "image-outline" : "document-outline"}
            aria-hidden
            size={17}
            color={colors.accent}
          />
          <View style={styles.label}>
            <Text style={{ color: colors.text }} numberOfLines={2}>
              {file.name}
            </Text>
            <Text style={[styles.size, { color: colors.muted }]}>{sizeLabel}</Text>
          </View>
        </Pressable>
        {confirmed && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("下载 {1}", "Download {1}", file.name)}
            accessibilityState={{ busy: saving }}
            disabled={!connected || saving}
            onPress={() => void download()}
            style={styles.download}
          >
            {saving ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons name="download-outline" size={19} color={colors.secondary} />
            )}
          </Pressable>
        )}
      </View>
      {open && (
        <TeamChatFilePreview
          file={file}
          sizeLabel={sizeLabel}
          read={read}
          attachedImage={data}
          connected={connected}
          saving={saving}
          downloadError={downloadError}
          onDownload={(encoded) => void download(encoded)}
          onClose={() => {
            setOpen(false);
            setDownloadError("");
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 9, overflow: "hidden" },
  preview: { alignItems: "center", justifyContent: "center" },
  imageTrigger: { alignSelf: "stretch", alignItems: "center" },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 2,
    paddingVertical: 3,
  },
  label: { minWidth: 0, flex: 1, paddingVertical: 4 },
  fileTrigger: {
    flex: 1,
    minHeight: 44,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  size: { fontSize: 12 },
  download: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  retry: {
    minHeight: 44,
    gap: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
});
