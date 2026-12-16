import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { mermaidTheme } from "@lumo/ui/mermaid-theme";
import { colors } from "./mobile-theme";
let runtime: Promise<string> | undefined;
export function MermaidDiagram({ source }: { source: string }) {
  const [script, setScript] = useState("");
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(240);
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
  useEffect(() => setFailed(false), [source]);
  if (!script || failed)
    return (
      <View>
        <Text selectable>{source}</Text>
        {failed && <Text>图表暂无法解析，已保留源码。</Text>}
      </View>
    );
  const input = JSON.stringify(source).replace(/</g, "\\u003c");
  return (
    <WebView
      style={{
        height,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 12,
      }}
      originWhitelist={["about:blank"]}
      onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
      onMessage={({ nativeEvent }) => {
        const size = Number(nativeEvent.data);
        if (Number.isFinite(size) && size > 0) setHeight(Math.max(120, Math.min(640, size)));
        else if (nativeEvent.data === "error") setFailed(true);
      }}
      source={{
        html: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';img-src data:;"><style>body{margin:0;padding:16px;text-align:center;--soft:${colors.canvas};--border:${colors.border};--text:${colors.text};--subtle:${colors.muted};--surface:${colors.surface};--accent-soft:${colors.brandSoft}}svg{max-width:100%;height:auto}</style><div id="diagram"></div><script>${script.replace(/<\/script/gi, "<\\/script")}</script><script>mermaid.initialize(${JSON.stringify(mermaidTheme).replace(/</g, "\\u003c")});mermaid.render('mobileDiagram',${input}).then(({svg})=>{document.getElementById('diagram').innerHTML=svg;window.ReactNativeWebView.postMessage(String(document.body.scrollHeight))}).catch(()=>window.ReactNativeWebView.postMessage('error'))</script>`,
      }}
    />
  );
}
