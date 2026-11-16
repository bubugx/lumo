import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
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

type Artifact = { path: string; name: string; extension: string };
const ArtifactContext = createContext<((href: string) => void) | undefined>(
  undefined,
);
export function ArtifactTextLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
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
    return decodeURIComponent(
      href.startsWith("file:") ? new URL(href).pathname : href,
    )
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
      GIF: "image/gif",
      PDF: "application/pdf",
      MP4: "video/mp4",
      MP3: "audio/mpeg",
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
  useEffect(() => {
    setSelected(undefined);
    return () => {
      ++generation.current;
    };
  }, [sessionId, message.id]);
  useEffect(() => {
    const stamp = ++generation.current;
    setData("");
    setError("");
    if (!selected) return;
    setBusy(true);
    if (
      !connection.state.snapshot.capabilities?.includes("message_artifacts")
    ) {
      setError("请先将电脑端 Lumo 更新到支持产物查看的版本");
      setBusy(false);
      return;
    }
    void (async () => {
      let offset = 0,
        full = "";
      for (let index = 0; index < 360; index++) {
        const page = await connection.request<{
          data: string;
          nextOffset: number | null;
        }>("get_message_artifact", {
          sessionId,
          messageId: message.id,
          path: selected.path,
          offset,
        });
        if (stamp !== generation.current) return;
        if (typeof page.data !== "string" || page.data.length > 196608)
          throw Error("产物数据无效");
        full += page.data;
        if (page.nextOffset === null) {
          setData(full);
          return;
        }
        if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)
          throw Error("产物读取中断，请重试");
        offset = page.nextOffset;
      }
      throw Error("文件过大，请在电脑端查看");
    })()
      .catch((e) => {
        if (stamp === generation.current) setError(e.message);
      })
      .finally(() => {
        if (stamp === generation.current) setBusy(false);
      });
    return () => {
      ++generation.current;
    };
  }, [selected, sessionId, message.id]);
  const open = (href: string) => {
    const path = pathOf(href);
    if (!path) return;
    setSelected(
      message.artifacts?.find((a) => a.path === path) || {
        path,
        name: path.split("/").pop() || path,
        extension: path.split(".").pop()?.toUpperCase() || "",
      },
    );
  };
  const save = async () => {
    if (!selected || !data) return;
    try {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      if (Platform.OS === "web") {
        const url = URL.createObjectURL(
          new Blob([bytes], { type: mime(selected.extension) }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = selected.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } else {
        const { File, Paths } = await import("expo-file-system");
        const file = new File(
          Paths.cache,
          selected.name.replace(/[/\\]/g, "_"),
        );
        file.write(bytes);
        const Sharing = await import("expo-sharing");
        if (await Sharing.isAvailableAsync())
          await Sharing.shareAsync(file.uri, {
            mimeType: mime(selected.extension),
          });
        else throw Error("当前设备不支持打开文件");
      }
    } catch (e) {
      setError((e as Error).message);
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
              <Ionicons
                name="document-text-outline"
                color={colors.secondary}
                size={21}
              />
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
        <Modal
          visible
          animationType="slide"
          onRequestClose={() => setSelected(undefined)}
        >
          <View style={s.modal}>
            <View style={s.header}>
              <Text numberOfLines={1} style={[s.text, { flex: 1 }]}>
                {selected.name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="下载产物"
                disabled={!data}
                onPress={() => void save()}
                style={s.action}
              >
                <Ionicons
                  name="download-outline"
                  size={22}
                  color={colors.text}
                />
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
            {busy && (
              <ActivityIndicator
                accessibilityLabel="加载产物"
                color={colors.accent}
              />
            )}{" "}
            {!!error && <Text style={[s.text, { padding: 16 }]}>{error}</Text>}
            {data && <ArtifactBody data={data} file={selected} />}
          </View>
        </Modal>
      )}
    </ArtifactContext.Provider>
  );
}
function ArtifactBody({ data, file }: { data: string; file: Artifact }) {
  const type = mime(file.extension),
    url = `data:${type};base64,${data}`;
  if (Platform.OS === "web" && /^(video|audio)\//.test(type))
    return React.createElement(type.split("/")[0], {
      src: url,
      controls: true,
      style: { width: "100%", maxHeight: "100%" },
    });
  if (type.startsWith("image/"))
    return (
      <Image
        source={{ uri: url }}
        accessibilityLabel={file.name}
        style={{ flex: 1, width: "100%" }}
        resizeMode="contain"
      />
    );
  if (file.extension === "HTML" || file.extension === "HTM") {
    const text = new TextDecoder().decode(
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    if (Platform.OS === "web")
      return React.createElement("iframe", {
        title: file.name,
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        srcDoc: `<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src https: data: blob: 'unsafe-inline' 'unsafe-eval';style-src https: data: 'unsafe-inline';img-src https: data: blob:;font-src https: data:;media-src https: data: blob:;connect-src https: data:;"><script>for(const name of ["localStorage","sessionStorage"]){const data=new Map;Object.defineProperty(window,name,{value:{get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(String(k))??null,setItem:(k,v)=>data.set(String(k),String(v)),removeItem:k=>data.delete(String(k)),clear:()=>data.clear()}})}</script>${text}`,
        style: { flex: 1, width: "100%", border: 0, background: "white" },
      });
  }
  if (Platform.OS === "web" && type === "application/pdf")
    return React.createElement("iframe", {
      title: file.name,
      src: url,
      style: { flex: 1, width: "100%", border: 0 },
    });
  if (/^(MD|MDX|MARKDOWN|TXT|CSV|JSON|HTML?|CSS|JS|TS)$/.test(file.extension)) {
    const text = new TextDecoder().decode(
      Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
        <Text
          selectable
          style={[s.text, { fontFamily: "monospace", lineHeight: 23 }]}
        >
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
      <Text style={s.text}>
        文件已读取，点击右上角下载，在设备上的应用中查看。
      </Text>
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
