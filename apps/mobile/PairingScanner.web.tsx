import { localize } from "./mobile-copy";
import React, { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import type { ScannerProps } from "./PairingScanner";
import ScannerGuide from "./ScannerGuide";

const buttonStyle: React.CSSProperties = {
  minHeight: 44,
  padding: "0 14px",
  border: "1px solid #ffffff60",
  borderRadius: 12,
  background: "transparent",
  color: "inherit",
  font: "inherit",
};

export default function PairingScanner({ onScan, onCancel }: ScannerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const callback = useRef(onScan);
  callback.current = onScan;
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const scan = () => {
      const element = video.current;
      if (stopped || !element || !context) return;
      if (element.readyState >= 2 && element.videoWidth) {
        const scale = Math.min(1, 960 / element.videoWidth);
        canvas.width = Math.round(element.videoWidth * scale);
        canvas.height = Math.round(element.videoHeight * scale);
        context.drawImage(element, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(frame.data, frame.width, frame.height, {
          inversionAttempts: "attemptBoth",
        });
        if (code) {
          stopped = true;
          stream?.getTracks().forEach((track) => track.stop());
          callback.current(code.data);
          return;
        }
      }
      timer = setTimeout(scan, 200);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unavailable");
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" } },
        });
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (video.current) {
          video.current.srcObject = stream;
          await video.current.play();
          scan();
        }
      } catch (cause) {
        if (!stopped)
          setError(
            (cause as Error).name === "NotAllowedError"
              ? localize(
                  "相机权限未开启，请在浏览器设置中允许相机访问后重试。",
                  "Camera permission is off. Allow access in browser settings and try again.",
                )
              : localize(
                  "无法启动相机，请确认设备有可用相机并通过 HTTPS 打开。",
                  "The camera could not start. Check that the device has a working camera and that the page uses HTTPS.",
                ),
          );
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [attempt]);
  return (
    <div
      style={{
        position: "relative",
        height: "100%",
        background: "#18131d",
        color: "#fff",
        fontFamily: "system-ui, sans-serif",
        display: "flex",
        flexDirection: "column",
        justifyContent: error ? "center" : "flex-end",
      }}
    >
      <video
        ref={video}
        autoPlay
        muted
        playsInline
        aria-label={localize(
          "扫描连接二维码的相机画面",
          "Camera view for scanning the connection QR code",
        )}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
      {!error && <ScannerGuide />}
      <div
        style={{
          position: "relative",
          margin: 24,
          padding: 24,
          borderRadius: 20,
          background: "#18131ddd",
        }}
      >
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>
          {localize("扫描电脑端二维码", "Scan the computer's QR code")}
        </h2>
        <p role={error ? "alert" : undefined} style={{ fontSize: 15, lineHeight: 1.5 }}>
          {error ||
            localize(
              "打开电脑端 Lumo → 设置 → 移动连接，将二维码放入画面。",
              "On your computer, open Lumo → Settings → Mobile connection, then align the QR code in the frame.",
            )}
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {error && (
            <button
              onClick={() => {
                setError("");
                setAttempt((value) => value + 1);
              }}
              style={buttonStyle}
            >
              {localize("重试相机", "Retry camera")}
            </button>
          )}
          <button onClick={onCancel} style={buttonStyle}>
            {localize("取消扫描", "Cancel scan")}
          </button>
        </div>
      </div>
    </div>
  );
}
