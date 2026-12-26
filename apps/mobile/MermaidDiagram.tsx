import { localize } from "./mobile-copy";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import * as Clipboard from "expo-clipboard";
import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { mermaidTheme } from "@lumo/ui/mermaid-theme";
import { useMobileTheme } from "./mobile-theme";
import Ionicons from "./MobileIcon";
let runtime: Promise<string> | undefined;
export function MermaidDiagram({ source }: { source: string }) {
  const { colors, scheme } = useMobileTheme();
  const [script, setScript] = useState("");
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(240);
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
  }, [source]);
  const input = JSON.stringify(source).replace(/</g, "\\u003c");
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
            if (Number.isFinite(size) && size > 0) setHeight(Math.max(120, Math.min(640, size)));
            else if (nativeEvent.data === "error") setFailed(true);
          }}
          source={{
            html: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data:;"><style>body{color-scheme:${scheme};background:${colors.surface};margin:0;padding:16px;text-align:center;--soft:${colors.canvas};--border:${colors.border};--text:${colors.text};--subtle:${colors.muted};--surface:${colors.surface};--accent-soft:${colors.brandSoft}}svg{max-width:100%;height:auto}</style><div id="diagram"></div><script>${script.replace(/<\/script/gi, "<\\/script")}</script><script>mermaid.initialize(${JSON.stringify(mermaidTheme).replace(/</g, "\\u003c")});mermaid.render('mobileDiagram',${input}).then(({svg})=>{document.getElementById('diagram').innerHTML=svg;window.ReactNativeWebView.postMessage(String(document.body.scrollHeight))}).catch(()=>window.ReactNativeWebView.postMessage('error'))</script>`,
          }}
        />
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
