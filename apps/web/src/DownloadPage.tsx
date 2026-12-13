import { Button as UiButton } from "@lumo/ui";
import React, { useEffect, useState } from "react";
import { Download, Monitor, Smartphone, Check, ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { detectPlatform, platforms, suggestedVariant } from "./platform.ts";
import QRCode from "qrcode";
import { clientDownloadURL } from "@lumo/protocol/client-download";
const mascot = "/mascot/lumo.png";
import "./download.less";

export default function DownloadPage({ mobileOnly = false }) {
  const [detected, setDetected] = useState(() => detectPlatform(navigator));
  const [selection, setSelection] = useState(() => {
    const selected = new URLSearchParams(window.location.search).get("platform");
    return platforms.some((p) => p.variants.some((v) => v.id === selected)) ? selected : null;
  });
  const [qr, setQr] = useState("");
  const [release, setRelease] = useState(null);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let active = true;
    (navigator as import("./platform.ts").PlatformNavigator).userAgentData
      ?.getHighEntropyValues?.(["architecture", "bitness", "platformVersion"])
      .then((hints) => {
        if (active) setDetected(detectPlatform(navigator, hints));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/downloads/latest.json", {
      cache: "no-cache",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("发布清单暂不可用");
        const data = await response.json();
        if (!Array.isArray(data.artifacts)) throw new Error("发布清单格式错误");
        setRelease(
          data.artifacts.flatMap((item) => {
            const url = clientDownloadURL(item);
            return url ? [{ ...item, url }] : [];
          }),
        );
      })
      .catch((error) => {
        if (error.name !== "AbortError") setLoadError(true);
      });
    return () => controller.abort();
  }, []);
  const choices = mobileOnly
    ? platforms.filter((item) => ["ios", "android"].includes(item.id))
    : platforms;
  const selected =
    selection && choices.some((item) => item.variants.some((v) => v.id === selection))
      ? selection
      : mobileOnly
        ? detected.os === "ios"
          ? "ios"
          : "android"
        : suggestedVariant(detected);
  const platform = platforms.find((item) => item.variants.some((v) => v.id === selected));
  const variant = platform.variants.find((item) => item.id === selected);
  const artifact = release?.find((item) => item.platform === selected);
  const mobile = ["ios", "android"].includes(platform.id);
  const iosWeb = platform.id === "ios";
  const qrArtifact = mobile ? artifact : release?.find((item) => item.platform === "android");
  const qrPlatform = qrArtifact?.platform === "ios" ? "iOS" : "Android";
  const mobileURL = iosWeb
    ? new URL("/mobile/", window.location.origin).href
    : qrArtifact
      ? new URL(qrArtifact.url, window.location.origin).href
      : "";
  useEffect(() => {
    let active = true;
    setQr("");
    if (!mobileURL) return;
    QRCode.toDataURL(mobileURL, { width: 176, margin: 2, errorCorrectionLevel: "M" })
      .then((value) => {
        if (active) setQr(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [mobileURL]);
  const uncertainArch =
    platform.variants.length > 1 && !detected.arch && platform.id === detected.os;
  return (
    <main className="download-page" aria-label={mobileOnly ? "移动连接" : "下载 Lumo"}>
      <section className="download-panel" aria-label="选择客户端下载版本">
        <div className="download-platforms" role="group" aria-label="设备系统">
          {choices.map((item) => (
            <UiButton
              key={item.id}
              aria-pressed={platform.id === item.id}
              onClick={() =>
                setSelection(
                  item.id === detected.os ? suggestedVariant(detected) : item.variants[0].id,
                )
              }
            >
              {["ios", "android"].includes(item.id) ? (
                <Smartphone size={16} />
              ) : (
                <Monitor size={16} />
              )}
              {item.name}
            </UiButton>
          ))}
        </div>
        <div className="download-client">
          <div className="download-client-copy">
            <span className="download-release-label">
              {mobile ? "随时，保持连接" : "属于你的 Agent 工作台"}
            </span>
            <h2>Lumo for {platform.name}</h2>
            <p>
              {mobile
                ? "连接在线的桌面端，查看任务进展、继续对话并回应授权。"
                : "对话、协作与工具，在一个专注的空间自然流动。"}
            </p>
            {platform.variants.length > 1 && (
              <div className="download-architectures" role="group" aria-label="处理器版本">
                {platform.variants.map((item) => (
                  <UiButton
                    key={item.id}
                    aria-pressed={item.id === selected}
                    onClick={() => setSelection(item.id)}
                  >
                    {item.id === selected && <Check size={14} />}
                    {item.label}
                  </UiButton>
                ))}
              </div>
            )}
            {uncertainArch && (
              <p className="download-compatibility">
                浏览器无法可靠识别处理器，请确认芯片类型后下载。
                {platform.id === "mac" && "可在苹果菜单 → 关于本机中查看。"}
              </p>
            )}
            {iosWeb ? (
              <a className="button primary download-action" href="/mobile/">
                <Smartphone size={17} /> 打开 iOS 网页版
              </a>
            ) : artifact ? (
              <>
                <a className="button primary download-action" href={artifact.url} download>
                  <Download size={17} />
                  下载 {platform.name} 版 · {variant.label}
                </a>
                <div className="download-file-meta">
                  v{artifact.version} · {artifact.preview ? "预览版 · " : ""}
                  {(artifact.bytes / 1048576).toFixed(1)} MB ·{" "}
                  {artifact.url.split(".").pop().toUpperCase()}
                </div>
              </>
            ) : (
              <div className="download-unavailable" role="status">
                {loadError
                  ? "暂时无法获取下载信息，请稍后重新打开本页。"
                  : !release
                    ? "正在获取可用版本…"
                    : "此版本正在准备中，暂未开放下载。"}
              </div>
            )}
            <p className="download-requirement">{variant.requirement}</p>
            {platform.id === "ios" && (
              <p className="download-compatibility">
                在 Safari 中打开即可使用，也可以通过分享菜单「添加到主屏幕」，从桌面快速打开。
              </p>
            )}
          </div>
          <img className="download-mascot" src={mascot} alt="Lumo 桌面伙伴" />
        </div>
        {(iosWeb || qrArtifact) && (
          <section className="download-mobile-entry" aria-label="手机扫码入口">
            {qr && (
              <img
                src={qr}
                width="144"
                height="144"
                alt={iosWeb ? "扫码打开 iOS 网页版" : `扫码下载 ${qrPlatform} 安装包`}
              />
            )}
            <div>
              <h3>{iosWeb ? "扫码打开 iOS 网页版" : `扫码下载 ${qrPlatform} 应用`}</h3>
              <p>
                {iosWeb
                  ? "使用 iPhone 或 iPad 扫码，在 Safari 中打开，扫描电脑端的连接二维码即可连接。"
                  : "手机扫描二维码安装应用，打开应用后扫描电脑端的连接二维码即可连接。"}
              </p>
              <a
                className="button secondary"
                href={iosWeb ? "/mobile/" : qrArtifact.url}
                download={iosWeb ? undefined : true}
              >
                {iosWeb ? "打开网页版" : `下载 ${qrPlatform} 应用`} <ArrowRight size={14} />
              </a>
            </div>
          </section>
        )}
        {iosWeb && (
          <div className="download-installation">
            <h3>打开与连接</h3>
            <ol>
              <li>使用 Safari 打开 Lumo 网页版；如需桌面入口，点击分享按钮 →「添加到主屏幕」。</li>
              <li>
                在电脑端开启移动连接，使用手机扫描电脑端生成的连接二维码，允许相机访问，并在电脑端确认连接。
              </li>
              <li>保持电脑端在线，即可发送消息和文件、切换任务或群聊模式，以及管理会话。</li>
            </ol>
          </div>
        )}
        {!iosWeb && artifact && (
          <div className="download-installation">
            <h3>安装与开始</h3>
            <ol>
              <li>
                {platform.id === "mac"
                  ? artifact.url.toLowerCase().endsWith(".dmg")
                    ? "打开下载的 DMG，将 Lumo 拖入右侧的「应用程序」。"
                    : "下载并解压 ZIP，将 Lumo 拖入「应用程序」。"
                  : "下载对应系统的安装包，并按系统提示完成安装。"}
              </li>
              <li>
                {mobile
                  ? "在电脑端开启移动连接，使用手机扫描配对码，并在电脑端确认连接。"
                  : "打开 Lumo，连接本机已有的 Agent，即可开始对话。"}
              </li>
            </ol>
            {artifact.preview && platform.id === "mac" && (
              <div className="download-macos-help">
                <h3>首次打开被 macOS 拦截？</h3>
                <p>
                  当前为未完成 Apple 公证的开发预览版。如果系统提示“无法验证开发者”或“Apple
                  无法验证此 App 是否包含恶意软件”，请先确认安装包来自 Lumo
                  下载页，再按以下步骤操作：
                </p>
                <ol>
                  <li>将 Lumo 放入「应用程序」，尝试打开一次，然后关闭拦截提示。</li>
                  <li>打开苹果菜单 →「系统设置」→「隐私与安全性」。</li>
                  <li>
                    向下滚动到「安全性」，在 Lumo
                    被阻止的提示旁点击「仍要打开」（部分系统显示为「仍然打开」）。
                  </li>
                  <li>按系统提示输入登录密码或使用 Touch ID，再点击「打开」。</li>
                </ol>
                <p>
                  这个按钮在尝试打开 App 后约一小时内可用；找不到时，请再次尝试打开
                  Lumo。公司管理的设备可能需要联系管理员。若系统明确提示应用会损坏电脑，请停止安装并核对来源。
                </p>
              </div>
            )}
            <details>
              <summary>查看文件校验值（SHA-256）</summary>
              <code>{artifact.sha256}</code>
            </details>
          </div>
        )}
      </section>
      <div className="download-bottom">
        <span>
          <Check size={15} /> 使用客户端无需注册账户
        </span>
        <Link to="/">
          了解 Lumo 的更多能力 <ArrowRight size={14} />
        </Link>
      </div>
    </main>
  );
}
