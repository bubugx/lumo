import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { connection, type MobileSession } from "./connection";
import { colors } from "./mobile-theme";
import Ionicons from "./MobileIcon";

type ArtifactPage = { data: string; bytes: number; revision?: string; nextOffset: number | null };
type CachedArtifact = {
  page: ArtifactPage;
  plain: boolean;
  blob?: Blob;
  size: number;
  expires: number;
};
const artifactCache = new Map<string, CachedArtifact>();
const knownText =
  /^(MD|MDX|MARKDOWN|TXT|CSV|TSV|JSONL?|CSS|SCSS|JSX?|MJS|CJS|TSX?|VUE|SVELTE|PY|RS|GO|JAVA|C|CPP|H|CS|RB|PHP|SH|BASH|SQL|XML|YA?ML|TOML|INI|LOG|DIFF|PATCH|CONFIG|ENV)$/i;
function remember(key: string, page: ArtifactPage, plain: boolean, blob?: Blob) {
  const size = blob?.size ?? page.data.length * 2;
  const budget = 128 * 1024 * 1024;
  if (size > budget) return;
  artifactCache.delete(key);
  artifactCache.set(key, { page, plain, blob, size, expires: Date.now() + 10 * 60 * 1000 });
  let total = [...artifactCache.values()].reduce((sum, entry) => sum + entry.size, 0);
  for (const [id, entry] of artifactCache) {
    if (total <= budget && artifactCache.size <= 64) break;
    total -= entry.size;
    artifactCache.delete(id);
  }
}
type Artifact = { path: string; name: string; extension: string };
const ArtifactContext = createContext<((href: string) => void) | undefined>(undefined);
export function ArtifactTextLink({ href, children }: { href: string; children: React.ReactNode }) {
  const open = useContext(ArtifactContext);
  return (
    <Text
      accessibilityRole="link"
      style={{ color: colors.accent }}
      onPress={() => {
        if (/^https?:\/\//i.test(href)) void Linking.openURL(href);
        else open?.(href);
      }}
    >
      {children}
    </Text>
  );
}
function pathOf(href: string) {
  try {
    return decodeURIComponent(href.startsWith("file:") ? new URL(href).pathname : href)
      .replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, "")
      .replaceAll("\\", "/")
      .replace(/^\.\//, "");
  } catch {
    return "";
  }
}
const mime = (extension: string) =>
  (
    ({
      HTML: "text/html",
      HTM: "text/html",
      PNG: "image/png",
      JPG: "image/jpeg",
      JPEG: "image/jpeg",
      SVG: "image/svg+xml",
      WEBP: "image/webp",
      AVIF: "image/avif",
      BMP: "image/bmp",
      GIF: "image/gif",
      PDF: "application/pdf",
      MP4: "video/mp4",
      WEBM: "video/webm",
      MOV: "video/quicktime",
      MP3: "audio/mpeg",
      M4A: "audio/mp4",
      WAV: "audio/wav",
      OGG: "audio/ogg",
      DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      XLSX: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      PPTX: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }) as Record<string, string>
  )[extension] || "application/octet-stream";
export function ArtifactScope({
  message,
  sessionId,
  children,
}: {
  message: MobileSession["messages"][number];
  sessionId: string;
  children: React.ReactNode;
}) {
  const [selected, setSelected] = useState<Artifact>();
  const [data, setData] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [displayReady, setDisplayReady] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [previewUri, setPreviewUri] = useState("");
  const [plain, setPlain] = useState(false);
  const [reload, setReload] = useState(0);
  const paged = !!connection.state.snapshot.capabilities?.includes("artifact_pages");
  const textPreview = !!selected && knownText.test(selected.extension);
  const pairing = connection.state.pairing;
  const cachePrefix = JSON.stringify([
    connection.state.activeDeviceId,
    pairing?.server,
    pairing?.room,
    sessionId,
    message.id,
    message.time,
  ]);
  useEffect(() => {
    setSelected(undefined);
    return () => {
      ++generation.current;
    };
  }, [sessionId, message.id]);
  useEffect(() => {
    const stamp = ++generation.current;
    setData("");
    setPreviewUri("");
    setPlain(false);
    setDisplayReady(false);
    setNextOffset(null);
    setError("");
    if (!selected) return;
    setBusy(true);
    if (!connection.state.snapshot.capabilities?.includes("message_artifacts")) {
      setError("请先将电脑端 Lumo 更新到支持产物查看的版本");
      setBusy(false);
      return;
    }
    const html = /^(HTML|HTM)$/.test(selected.extension);
    let format = paged && !html ? (textPreview ? "text" : "binary") : undefined;
    const key = JSON.stringify([cachePrefix, selected.path, format, offset]);
    const show = (page: ArtifactPage) => {
      setData(page.data);
      setDisplayReady(true);
      setNextOffset(page.nextOffset);
    };
    const cached = artifactCache.get(key);
    if (cached && cached.expires > Date.now()) {
      artifactCache.delete(key);
      artifactCache.set(key, cached);
      show(cached.page);
      setPlain(cached.plain);
      if (cached.blob) {
        const cachedUrl = URL.createObjectURL(cached.blob);
        setPreviewUri(cachedUrl);
        setBusy(false);
        return () => URL.revokeObjectURL(cachedUrl);
      }
      setBusy(false);
      return;
    }
    let objectUrl = "";
    void (async () => {
      const request = (position: number) =>
        connection.request<ArtifactPage>("get_message_artifact", {
          sessionId,
          messageId: message.id,
          path: selected.path,
          offset: position,
          format,
        });
      if (html && paged) {
        const metadata = await connection.request<{ bytes: number }>("get_message_artifact", {
          sessionId,
          messageId: message.id,
          path: selected.path,
          offset: 0,
          format: "metadata",
        });
        if (stamp !== generation.current) return;
        if (metadata.bytes > 4 * 1024 * 1024) format = "text";
      }
      let page = await request(offset);
      if (stamp !== generation.current) return;
      const fileType = mime(selected.extension);
      const fileBacked =
        format === "binary" &&
        Platform.OS === "web" &&
        (/^(video|audio|image)\//.test(fileType) || fileType === "application/pdf");
      if (format === "binary" && !fileBacked && !fileType.startsWith("image/")) {
        // Unsupported inline formats can be downloaded directly without
        // transferring the entire file once before the user asks to save it.
        setDisplayReady(true);
        return;
      }
      const fragments: string[] = [];
      const binaryParts: BlobPart[] = [];
      const add = (chunk: string) => {
        if (fileBacked)
          binaryParts.push(Uint8Array.from(atob(chunk), (value) => value.charCodeAt(0)));
        else fragments.push(chunk);
      };
      const bytes = page.bytes;
      const revision = page.revision;
      add(page.data);
      if (format !== "text") {
        while (page.nextOffset !== null) {
          const position = page.nextOffset;
          page = await request(position);
          if (stamp !== generation.current) return;
          if (page.revision !== revision || page.bytes !== bytes)
            throw Error("文件已更新，请重新打开预览");
          if (page.nextOffset !== null && page.nextOffset <= position) throw Error("文件读取中断");
          add(page.data);
        }
      }
      if (fileBacked) {
        const blob = new Blob(binaryParts, { type: fileType });
        remember(key, { ...page, data: "" }, false, blob);
        objectUrl = URL.createObjectURL(blob);
        setPreviewUri(objectUrl);
        setDisplayReady(true);
      } else {
        const result = { ...page, data: fragments.join("") };
        remember(key, result, format === "text");
        setPlain(format === "text");
        show(result);
      }
    })()
      .catch((e) => {
        if (stamp === generation.current) setError(e.message);
      })
      .finally(() => {
        if (stamp === generation.current) setBusy(false);
      });
    return () => {
      ++generation.current;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selected, offset, paged, textPreview, cachePrefix, sessionId, message.id, reload]);
  const open = (href: string) => {
    const path = pathOf(href);
    if (!path) return;
    setOffset(0);
    setSelected(
      message.artifacts?.find((a) => a.path === path) || {
        path,
        name: path.split("/").pop() || path,
        extension: path.split(".").pop()?.toUpperCase() || "",
      },
    );
  };
  const save = async () => {
    if (!selected || downloadBusy) return;
    const stamp = generation.current;
    setDownloadBusy(true);
    setError("");
    try {
      if (previewUri && Platform.OS === "web") {
        const link = document.createElement("a");
        link.href = previewUri;
        link.download = selected.name;
        link.click();
        return;
      }
      const fileType = mime(selected.extension);
      const fileName = selected.name.replace(/[/\\]/g, "_");
      const html = /^(HTML|HTM)$/.test(selected.extension);
      const fileSystem = Platform.OS === "web" ? undefined : await import("expo-file-system");
      const file = fileSystem ? new fileSystem.File(fileSystem.Paths.cache, fileName) : undefined;
      file?.create({ overwrite: true });
      const handle = file?.open();
      const parts: BlobPart[] = [];
      const write = (chunk: string) => {
        const bytes = Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0));
        if (handle) handle.writeBytes(bytes);
        else parts.push(bytes);
      };
      try {
        if (data && !plain) write(data);
        else {
          let position: number | null = 0;
          let revision: string | undefined;
          while (position !== null) {
            if (stamp !== generation.current) return;
            const page: ArtifactPage = await connection.request("get_message_artifact", {
              sessionId,
              messageId: message.id,
              path: selected.path,
              offset: position,
              format: paged && (!html || plain) ? "binary" : undefined,
            });
            if (position === 0) revision = page.revision;
            if (revision !== page.revision) throw Error("文件已更新，请重新下载");
            if (page.nextOffset !== null && page.nextOffset <= position)
              throw Error("文件读取中断");
            write(page.data);
            position = page.nextOffset;
          }
        }
      } finally {
        handle?.close();
      }
      if (stamp !== generation.current) return;
      if (file) {
        const Sharing = await import("expo-sharing");
        if (await Sharing.isAvailableAsync())
          await Sharing.shareAsync(file.uri, { mimeType: fileType });
        else throw Error("当前设备不支持打开文件");
      } else {
        const url = URL.createObjectURL(new Blob(parts, { type: fileType }));
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch (e) {
      if (stamp === generation.current) setError((e as Error).message);
    } finally {
      setDownloadBusy(false);
    }
  };
  return (
    <ArtifactContext.Provider value={open}>
      {children}
      {!!message.artifacts?.length && (
        <View style={{ marginTop: 12, gap: 8 }} accessibilityLabel="交付产物">
          <Text style={s.muted}>交付产物 · {message.artifacts.length}</Text>
          {message.artifacts.map((file) => (
            <Pressable
              key={file.path}
              accessibilityRole="button"
              accessibilityLabel={`查看产物 ${file.name}`}
              onPress={() => open(file.path)}
              style={s.card}
            >
              <Ionicons name="document-text-outline" color={colors.secondary} size={21} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={2} style={s.text}>
                  {file.name}
                </Text>
                <Text style={s.muted}>{file.extension}</Text>
              </View>
              <Ionicons name="chevron-forward" size={17} color={colors.muted} />
            </Pressable>
          ))}
        </View>
      )}
      {!!selected && (
        <Modal visible animationType="slide" onRequestClose={() => setSelected(undefined)}>
          <View style={s.modal}>
            <View style={s.header}>
              <Text numberOfLines={1} style={[s.text, { flex: 1 }]}>
                {selected.name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="下载产物"
                disabled={!displayReady || downloadBusy}
                onPress={() => void save()}
                style={s.action}
              >
                <Ionicons name="download-outline" size={22} color={colors.text} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="刷新产物预览"
                disabled={busy || downloadBusy}
                style={s.action}
                onPress={() => {
                  for (const key of artifactCache.keys()) {
                    const [scope, path] = JSON.parse(key) as [string, string];
                    if (scope === cachePrefix && path === selected.path) artifactCache.delete(key);
                  }
                  setOffset(0);
                  setReload((value) => value + 1);
                }}
              >
                <Ionicons name="refresh-outline" size={21} color={colors.text} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭产物预览"
                onPress={() => setSelected(undefined)}
                style={s.action}
              >
                <Ionicons name="close" size={24} color={colors.text} />
              </Pressable>
            </View>
            {busy && <ActivityIndicator accessibilityLabel="加载产物" color={colors.accent} />}{" "}
            {!!error && <Text style={[s.text, { padding: 16 }]}>{error}</Text>}
            {displayReady && (
              <ArtifactBody
                key={offset}
                data={data}
                uri={previewUri}
                file={selected}
                plain={plain}
              />
            )}
            {downloadBusy && (
              <ActivityIndicator accessibilityLabel="下载产物" color={colors.secondary} />
            )}
            {displayReady && (offset > 0 || nextOffset !== null) && (
              <View style={s.header}>
                {offset > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    style={s.action}
                    onPress={() => setOffset(0)}
                  >
                    <Text style={s.text}>回到开头</Text>
                  </Pressable>
                )}
                {nextOffset !== null && (
                  <Pressable
                    accessibilityRole="button"
                    style={s.action}
                    onPress={() => setOffset(nextOffset)}
                  >
                    <Text style={s.text}>下一段</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        </Modal>
      )}
    </ArtifactContext.Provider>
  );
}
function ArtifactBody({
  data,
  uri,
  file,
  plain,
}: {
  data: string;
  uri: string;
  file: Artifact;
  plain: boolean;
}) {
  const type = mime(file.extension),
    url = uri || `data:${type};base64,${data}`;
  const loaded = !!(uri || data);
  if (loaded && Platform.OS === "web" && /^(video|audio)\//.test(type))
    return React.createElement(type.split("/")[0], {
      src: url,
      controls: true,
      style: { width: "100%", maxHeight: "100%" },
    });
  if (loaded && type.startsWith("image/"))
    return (
      <Image
        source={{ uri: url }}
        accessibilityLabel={file.name}
        style={{ flex: 1, width: "100%" }}
        resizeMode="contain"
      />
    );
  if (data && (file.extension === "HTML" || file.extension === "HTM")) {
    const text = new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    if (Platform.OS === "web")
      return React.createElement("iframe", {
        title: file.name,
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        srcDoc: `<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src https: data: blob: 'unsafe-inline' 'unsafe-eval';style-src https: data: 'unsafe-inline';img-src https: data: blob:;font-src https: data:;media-src https: data: blob:;connect-src https: data:;"><script>for(const name of ["localStorage","sessionStorage"]){const data=new Map;Object.defineProperty(window,name,{value:{get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(String(k))??null,setItem:(k,v)=>data.set(String(k),String(v)),removeItem:k=>data.delete(String(k)),clear:()=>data.clear()}})}</script>${text}`,
        style: { flex: 1, width: "100%", border: 0, background: "white" },
      });
  }
  if (loaded && Platform.OS === "web" && type === "application/pdf")
    return React.createElement("iframe", {
      title: file.name,
      src: url,
      style: { flex: 1, width: "100%", border: 0 },
    });
  if (plain || (data && (knownText.test(file.extension) || /^(HTML|HTM)$/.test(file.extension)))) {
    const text = plain
      ? data
      : new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
        <Text selectable style={[s.text, { fontFamily: "monospace", lineHeight: 23 }]}>
          {text}
        </Text>
      </ScrollView>
    );
  }
  return (
    <View
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
        padding: 24,
        gap: 12,
      }}
    >
      <Ionicons name="document-outline" size={40} color={colors.muted} />
      <Text style={s.text}>使用右上角下载，在设备上的应用中查看此文件。</Text>
    </View>
  );
}
const s = StyleSheet.create({
  modal: {
    flex: 1,
    backgroundColor: colors.surface,
    paddingTop: 44,
    paddingBottom: 20,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    minHeight: 56,
  },
  action: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { color: colors.text, fontSize: 14 },
  muted: { color: colors.muted, fontSize: 12 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    minHeight: 60,
  },
});
