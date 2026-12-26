import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import ScannerGuide from "./ScannerGuide";

export type ScannerProps = {
  onScan: (value: string) => void;
  onCancel: () => void;
};
export default function PairingScanner({ onScan, onCancel }: ScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [error, setError] = useState("");
  const handled = useRef(false);
  useEffect(() => {
    void requestPermission().catch(() =>
      setError(
        localize(
          "无法访问相机，请在系统设置中允许相机权限。",
          "Camera access is unavailable. Allow it in system settings.",
        ),
      ),
    );
  }, []);
  return (
    <View style={styles.root}>
      {permission?.granted && !error && (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onMountError={() =>
            setError(
              localize(
                "无法启动相机，请关闭其他使用相机的应用后重试。",
                "Could not start the camera. Close any apps using it and try again.",
              ),
            )
          }
          onBarcodeScanned={({ data }) => {
            if (!handled.current) {
              handled.current = true;
              onScan(data);
            }
          }}
        />
      )}
      {permission?.granted && !error && <ScannerGuide />}
      <View style={styles.guide}>
        <Text style={styles.title}>
          {localize("扫描电脑端二维码", "Scan the computer's QR code")}
        </Text>
        <Text style={styles.text}>
          {error ||
            (permission && !permission.granted
              ? localize(
                  "请允许相机访问，扫描电脑端的连接二维码。",
                  "Allow camera access to scan the connection QR code on your computer.",
                )
              : localize(
                  "打开电脑端 Lumo → 设置 → 移动连接，将二维码放入画面。",
                  "On your computer, open Lumo → Settings → Mobile connection, then align the QR code in the frame.",
                ))}
        </Text>
        {(error || (permission && !permission.granted)) && (
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => {
              setError("");
              void requestPermission();
            }}
          >
            <Text style={styles.text}>{localize("重试相机", "Retry camera")}</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" style={styles.button} onPress={onCancel}>
          <Text style={styles.text}>{localize("取消扫描", "Cancel scan")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#18131d" },
  guide: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 48,
    gap: 16,
    backgroundColor: "#18131ddd",
    padding: 24,
    borderRadius: 20,
  },
  title: { color: "#fff", fontSize: 22, fontWeight: "600" },
  text: { color: "#fff", fontSize: 16, lineHeight: 24 },
  button: {
    padding: 14,
    borderWidth: 1,
    borderColor: "#ffffff60",
    borderRadius: 12,
    alignItems: "center",
  },
});
