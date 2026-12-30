import { localize } from "./mobile-copy";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import * as Clipboard from "expo-clipboard";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { mermaidTheme } from "@lumo/ui/mermaid-theme";
import { useMobileTheme } from "./mobile-theme";
import Ionicons from "./MobileIcon";
import { NavigationModal } from "./NavigationModal";

let runtime: Promise<string> | undefined;

const previewLayout = `
  html,body{height:100%;overflow:hidden;padding:0}
  #viewport{height:100%;overflow:auto}
  #diagram{box-sizing:border-box;display:grid;place-items:center;min-width:100%;min-height:100%;width:max-content;height:max-content;padding:16px}
  #diagram>svg{display:block;max-width:none!important}
`;
const previewZoom = `
  const viewport = document.getElementById('viewport');
  const vector = target.querySelector('svg');
  const {width, height} = vector.viewBox.baseVal;
  let zoom = 1;
  window.setDiagramZoom = (value) => {
    const x = value === 1 ? .5 : (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth;
    const y = value === 1 ? .5 : (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight;
    zoom = value;
    const fit = Math.max(0, Math.min((viewport.clientWidth - 32) / width, (viewport.clientHeight - 32) / height));
    vector.style.setProperty('width', width * fit * zoom + 'px', 'important');
    vector.style.setProperty('height', height * fit * zoom + 'px', 'important');
    viewport.scrollTo(x * viewport.scrollWidth - viewport.clientWidth / 2, y * viewport.scrollHeight - viewport.clientHeight / 2);
  };
  window.setDiagramZoom(1);
  window.addEventListener('resize', () => window.setDiagramZoom(zoom));
`;

export function MermaidDiagram({ source }: { source: string }) {
  const { colors, scheme } = useMobileTheme();
  const [script, setScript] = useState("");
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(240);
  const [renderedSource, setRenderedSource] = useState<string>();
  const [preview, setPreview] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copiedSource, setCopiedSource] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const copied = copiedSource === source;
  useEffect(() => {
    if (copiedSource === undefined) return;
    const timer = setTimeout(() => setCopiedSource(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copiedSource]);
  const copy = async () => {
    setCopyError(false);
    try {
      await Clipboard.setStringAsync(source);
      setCopiedSource(source);
    } catch {
      setCopyError(true);
    }
  };
  useEffect(() => {
    let alive = true;
    runtime ??= Asset.loadAsync(require("./assets/mermaid-runtime.txt"))
      .then(([asset]) => new File(asset.localUri || asset.uri).text())
      .then((text) => text.replace(/<\/script/gi, "<\\/script"))
      .catch((error) => {
        runtime = undefined;
        throw error;
      });
    void runtime
      .then((text) => {
        if (alive) setScript(text);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    setFailed(false);
    setCopyError(false);
    setRenderedSource(undefined);
    setPreview(false);
  }, [source]);
  const diagramSource = useMemo(
    () =>
      (fullscreen = false) => ({
        html: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data:;">
    <style>body{color-scheme:${scheme};background:${colors.surface};margin:0;padding:${fullscreen ? 0 : 16}px;text-align:center;--soft:${colors.canvas};--border:${colors.border};--text:${colors.text};--subtle:${colors.muted};--surface:${colors.surface};--accent-soft:${colors.brandSoft}}svg{max-width:100%;height:auto}${fullscreen ? previewLayout : ""}</style>
    <div id="viewport"><div id="diagram"></div></div><script>${script}</script>
    <script>mermaid.initialize(${JSON.stringify(mermaidTheme).replace(/</g, "\\u003c")});
    mermaid.render('mobileDiagram',${JSON.stringify(source).replace(/</g, "\\u003c")}).then(({svg})=>{
      const target = document.getElementById('diagram');
      target.innerHTML = svg;
      ${fullscreen ? previewZoom : "target.addEventListener('click', () => window.ReactNativeWebView.postMessage('preview'));"}
      window.ReactNativeWebView.postMessage(${fullscreen ? "'ready'" : "String(document.body.scrollHeight)"});
    }).catch(()=>window.ReactNativeWebView.postMessage('error'))</script>`,
      }),
    [colors, scheme, script, source],
  );
  const inlineSource = useMemo(() => diagramSource(), [diagramSource]);
  const fullscreenSource = useMemo(
    () => (preview && renderedSource === source ? diagramSource(true) : undefined),
    [diagramSource, preview, renderedSource, source],
  );
  return (
    <View
      style={{
        marginVertical: 12,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 12,
        overflow: "hidden",
        backgroundColor: colors.surface,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 4,
          padding: 6,
        }}
      >
        {renderedSource === source && !failed && !showSource && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("全屏查看流程图", "View diagram full screen")}
            hitSlop={6}
            onPress={() => setPreview(true)}
            style={{ padding: 7, minHeight: 32 }}
          >
            <Ionicons name="expand-outline" size={16} color={colors.text} />
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            showSource
              ? localize("查看流程图", "View diagram")
              : localize("查看流程图源码", "View diagram source")
          }
          accessibilityState={{ selected: showSource }}
          hitSlop={6}
          onPress={() => setShowSource((value) => !value)}
          style={{ flexDirection: "row", alignItems: "center", gap: 5, padding: 6, minHeight: 32 }}
        >
          <Ionicons
            name={showSource ? "git-network-outline" : "code-slash-outline"}
            size={15}
            color={colors.text}
          />
          <Text style={{ color: colors.text, fontSize: 12 }}>
            {showSource ? localize("流程图", "Diagram") : localize("源码", "Source")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            copied
              ? localize("已复制流程图源码", "Diagram source copied")
              : localize("复制流程图源码", "Copy diagram source")
          }
          hitSlop={6}
          onPress={() => void copy()}
          style={{ padding: 7, minHeight: 32 }}
        >
          <Ionicons
            name={copied ? "checkmark-outline" : "copy-outline"}
            size={16}
            color={colors.text}
          />
        </Pressable>
      </View>
      {!script || failed || showSource ? (
        <ScrollView style={{ maxHeight: 640 }} contentContainerStyle={{ padding: 16 }}>
          <Text selectable style={{ color: colors.text, fontFamily: "monospace", fontSize: 12 }}>
            {source}
          </Text>
        </ScrollView>
      ) : (
        <WebView
          style={{
            height,
            backgroundColor: colors.surface,
          }}
          originWhitelist={["about:blank"]}
          onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
          onMessage={({ nativeEvent }) => {
            const size = Number(nativeEvent.data);
            if (Number.isFinite(size) && size > 0) {
              setHeight(Math.max(120, Math.min(640, size)));
              setRenderedSource(source);
            } else if (nativeEvent.data === "preview") setPreview(true);
            else if (nativeEvent.data === "error") setFailed(true);
          }}
          source={inlineSource}
        />
      )}
      {fullscreenSource && (
        <NativeDiagramPreview source={fullscreenSource} onClose={() => setPreview(false)} />
      )}
      {failed && (
        <Text style={{ color: colors.muted, padding: 12 }}>
          {localize(
            "图表暂无法解析，已保留源码。",
            "The diagram could not be parsed. Its source is still available.",
          )}
        </Text>
      )}
      {copyError && (
        <Text accessibilityRole="alert" style={{ color: colors.text, padding: 12 }}>
          {localize(
            "复制失败，请切换源码后手动复制。",
            "Copy failed. Switch to the source and copy it manually.",
          )}
        </Text>
      )}
    </View>
  );
}

function NativeDiagramPreview({
  source,
  onClose,
}: {
  source: { html: string };
  onClose: () => void;
}) {
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const webview = useRef<WebView>(null);
  const [zoom, setZoom] = useState(1);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  function resize(next: number) {
    setZoom(next);
    webview.current?.injectJavaScript(`window.setDiagramZoom(${next}); true;`);
  }
  const fitLabel = localize("适合窗口", "Fit to window");
  return (
    <NavigationModal visible animationType="fade" onRequestClose={onClose}>
      <View
        accessibilityViewIsModal
        style={{
          flex: 1,
          backgroundColor: colors.surface,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 10,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Text
            numberOfLines={1}
            style={{ flex: 1, color: colors.text, fontSize: 15, fontWeight: "600" }}
          >
            {localize("流程图预览", "Diagram preview")}
          </Text>
          {(
            [
              [
                localize("缩小流程图", "Zoom out diagram"),
                "remove",
                zoom <= 1,
                () => resize(Math.max(1, zoom / 1.5)),
              ],
              [fitLabel, undefined, zoom === 1, () => resize(1)],
              [
                localize("放大流程图", "Zoom in diagram"),
                "add",
                zoom >= 8,
                () => resize(Math.min(8, zoom * 1.5)),
              ],
            ] as const
          ).map(([label, icon, disabled, onPress]) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              disabled={disabled || !ready}
              onPress={onPress}
              style={{ padding: 10, opacity: disabled && icon ? 0.45 : 1 }}
            >
              {icon ? (
                <Ionicons name={icon} size={20} color={colors.text} />
              ) : (
                <Text style={{ color: colors.text }}>
                  {zoom === 1 ? fitLabel : `${Math.round(zoom * 100)}%`}
                </Text>
              )}
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("关闭流程图预览", "Close diagram preview")}
            onPress={onClose}
            style={{ padding: 10 }}
          >
            <Ionicons name="close" size={22} color={colors.text} />
          </Pressable>
        </View>
        {failed ? (
          <Text accessibilityRole="alert" style={{ padding: 16, color: colors.text }}>
            {localize("无法打开流程图预览。", "Could not open the diagram preview.")}
          </Text>
        ) : (
          <WebView
            ref={webview}
            style={{ flex: 1, backgroundColor: colors.surface }}
            originWhitelist={["about:blank"]}
            onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
            source={source}
            onLoadStart={() => {
              setReady(false);
              setZoom(1);
            }}
            onError={() => setFailed(true)}
            onMessage={({ nativeEvent }) => {
              if (nativeEvent.data === "ready") setReady(true);
              else if (nativeEvent.data === "error") setFailed(true);
            }}
          />
        )}
      </View>
    </NavigationModal>
  );
}
