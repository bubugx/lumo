import { localize } from "./mobile-copy";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { mobileService as service } from "./service";
export function useAndroidUpdate() {
  const current = Constants.expoConfig?.version || "0.1.5";
  const [update, setUpdate] = useState<{ version: string; url: string }>();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const check = async (manual = true) => {
    if (Platform.OS !== "android") return;
    if (!service) {
      if (manual)
        setMessage(
          localize(
            "此版本未配置更新服务，请向发布者获取新版安装包",
            "This version has no update service configured. Get the latest installer from the distributor.",
          ),
        );
      return;
    }
    setChecking(true);
    setMessage("");
    try {
      const response = await fetch(service + "/downloads/latest.json", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const manifest = await response.json();
      const artifact = manifest.artifacts?.find((a: any) => a.platform === "android");
      const url = clientDownloadURL(artifact);
      const newer = (a: string, b: string) => {
        const left = a.split(".").map(Number),
          right = b.split(".").map(Number);
        for (let i = 0; i < 3; i++) {
          if (left[i] !== right[i]) return left[i] > right[i];
        }
        return false;
      };
      if (
        artifact &&
        /^\d+\.\d+\.\d+$/.test(artifact.version) &&
        url?.endsWith(".apk") &&
        newer(artifact.version, current)
      ) {
        setUpdate({
          version: artifact.version,
          url: new URL(url, service).href,
        });
      } else {
        setUpdate(undefined);
        if (manual) setMessage(localize("已是最新版本", "You're up to date"));
      }
    } catch {
      if (manual)
        setMessage(
          localize("暂时无法检查更新，请稍后重试", "Could not check for updates. Try again later."),
        );
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    void check(false);
  }, []);
  return {
    current,
    update,
    checking,
    message,
    check,
    download: () => update && Linking.openURL(update.url),
  };
}
