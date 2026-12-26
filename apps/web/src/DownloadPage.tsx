import { Button as UiButton } from "@lumo/ui";
import React, { useEffect, useState } from "react";
import { Download, Monitor, Smartphone, Check, ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { detectPlatform, platforms, suggestedVariant } from "./platform.ts";
import QRCode from "qrcode";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { useWebsiteLanguage } from "./language";
const mascot = "/mascot/lumo.png";
import "./download.less";

export default function DownloadPage({ mobileOnly = false }) {
  const { locale, t } = useWebsiteLanguage();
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
        if (!response.ok) throw new Error("Release manifest unavailable");
        const data = await response.json();
        if (!Array.isArray(data.artifacts)) throw new Error("Invalid release manifest");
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
  const variantLabel = t(variant.label[0], variant.label[1]);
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
    <main
      className="download-page"
      aria-label={mobileOnly ? t("移动连接", "Mobile connection") : t("下载 Lumo", "Download Lumo")}
    >
      <section
        className="download-panel"
        aria-label={t("选择客户端下载版本", "Choose a client version")}
      >
        <div
          className="download-platforms"
          role="group"
          aria-label={t("设备系统", "Operating system")}
        >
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
              {mobile
                ? t("随时，保持连接", "Stay connected")
                : t("属于你的 Agent 工作台", "Your agent workbench")}
            </span>
            <h2>Lumo for {platform.name}</h2>
            <p>
              {mobile
                ? t(
                    "连接在线的桌面端，查看任务进展、继续对话并回应授权。",
                    "Connect to an online desktop to check tasks, continue conversations, and respond to approval requests.",
                  )
                : t(
                    "对话、协作与工具，在一个专注的空间自然流动。",
                    "Conversations, collaboration, and tools in one focused workspace.",
                  )}
            </p>
            {platform.variants.length > 1 && (
              <div
                className="download-architectures"
                role="group"
                aria-label={t("处理器版本", "Processor architecture")}
              >
                {platform.variants.map((item) => (
                  <UiButton
                    key={item.id}
                    aria-pressed={item.id === selected}
                    onClick={() => setSelection(item.id)}
                  >
                    {item.id === selected && <Check size={14} />}
                    {t(item.label[0], item.label[1])}
                  </UiButton>
                ))}
              </div>
            )}
            {uncertainArch && (
              <p className="download-compatibility">
                {t(
                  "浏览器无法可靠识别处理器，请确认芯片类型后下载。",
                  "Your browser couldn’t identify the processor. Check the chip type before downloading.",
                )}
                {platform.id === "mac" &&
                  t("可在苹果菜单 → 关于本机中查看。", " Check Apple menu → About This Mac.")}
              </p>
            )}
            {iosWeb ? (
              <a className="button primary download-action" href="/mobile/">
                <Smartphone size={17} /> {t("打开 iOS 网页版", "Open the iOS web app")}
              </a>
            ) : artifact ? (
              <>
                <a className="button primary download-action" href={artifact.url} download>
                  <Download size={17} />
                  {t(`下载 ${platform.name} 版`, `Download for ${platform.name}`)}
                  {variantLabel !== platform.name && ` · ${variantLabel}`}
                </a>
                <div className="download-file-meta">
                  v{artifact.version} · {artifact.preview ? t("预览版 · ", "Preview · ") : ""}
                  {new Intl.NumberFormat(locale, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }).format(artifact.bytes / 1048576)}{" "}
                  MB · {artifact.url.split(".").pop().toUpperCase()}
                </div>
              </>
            ) : (
              <div className="download-unavailable" role="status">
                {loadError
                  ? t(
                      "暂时无法获取下载信息，请稍后重新打开本页。",
                      "Download information couldn’t be loaded. Reload this page in a moment.",
                    )
                  : !release
                    ? t("正在获取可用版本…", "Checking available versions…")
                    : t(
                        "此版本正在准备中，暂未开放下载。",
                        "This version isn’t available to download yet.",
                      )}
              </div>
            )}
            <p className="download-requirement">
              {t(variant.requirement[0], variant.requirement[1])}
            </p>
            {platform.id === "ios" && (
              <p className="download-compatibility">
                {t(
                  "在 Safari 中打开即可使用，也可以通过分享菜单「添加到主屏幕」，从桌面快速打开。",
                  "Open it in Safari, or use Share → Add to Home Screen for quick access.",
                )}
              </p>
            )}
          </div>
          <img
            className="download-mascot"
            src={mascot}
            alt={t("Lumo 桌面伙伴", "Lumo desktop mascot")}
          />
        </div>
        {(iosWeb || qrArtifact) && (
          <section
            className="download-mobile-entry"
            aria-label={t("手机扫码入口", "Scan with your phone")}
          >
            {qr && (
              <img
                src={qr}
                width="144"
                height="144"
                alt={
                  iosWeb
                    ? t("扫码打开 iOS 网页版", "QR code for the iOS web app")
                    : t(
                        `扫码下载 ${qrPlatform} 安装包`,
                        `QR code to download the ${qrPlatform} installer`,
                      )
                }
              />
            )}
            <div>
              <h3>
                {iosWeb
                  ? t("扫码打开 iOS 网页版", "Scan to open the iOS web app")
                  : t(`扫码下载 ${qrPlatform} 应用`, `Scan to download the ${qrPlatform} app`)}
              </h3>
              <p>
                {iosWeb
                  ? t(
                      "使用 iPhone 或 iPad 扫码，在 Safari 中打开，扫描电脑端的连接二维码即可连接。",
                      "Scan with your iPhone or iPad and open Lumo in Safari. Then scan the pairing code on your computer to connect.",
                    )
                  : t(
                      "手机扫描二维码安装应用，打开应用后扫描电脑端的连接二维码即可连接。",
                      "Scan with your phone to install Lumo. Open the app and scan the pairing code on your computer to connect.",
                    )}
              </p>
              <a
                className="button secondary"
                href={iosWeb ? "/mobile/" : qrArtifact.url}
                download={iosWeb ? undefined : true}
              >
                {iosWeb
                  ? t("打开网页版", "Open the web app")
                  : t(`下载 ${qrPlatform} 应用`, `Download the ${qrPlatform} app`)}{" "}
                <ArrowRight size={14} />
              </a>
            </div>
          </section>
        )}
        {iosWeb && (
          <div className="download-installation">
            <h3>{t("打开与连接", "Open and connect")}</h3>
            <ol>
              <li>
                {t(
                  "使用 Safari 打开 Lumo 网页版；如需桌面入口，点击分享按钮 →「添加到主屏幕」。",
                  "Open Lumo in Safari. To add a shortcut, tap Share → Add to Home Screen.",
                )}
              </li>
              <li>
                {t(
                  "在电脑端开启移动连接，使用手机扫描电脑端生成的连接二维码，允许相机访问，并在电脑端确认连接。",
                  "Enable mobile connections on your computer. Allow camera access on your phone, scan the pairing code shown on the computer, and confirm the connection there.",
                )}
              </li>
              <li>
                {t(
                  "保持电脑端在线，即可发送消息和文件、切换任务或群聊模式，以及管理会话。",
                  "Keep your desktop online to send messages and files, switch tasks or group chat modes, and manage conversations.",
                )}
              </li>
            </ol>
          </div>
        )}
        {!iosWeb && artifact && (
          <div className="download-installation">
            <h3>{t("安装与开始", "Install and get started")}</h3>
            <ol>
              <li>
                {platform.id === "mac"
                  ? artifact.url.toLowerCase().endsWith(".dmg")
                    ? t(
                        "打开下载的 DMG，将 Lumo 拖入右侧的「应用程序」。",
                        "Open the downloaded DMG and drag Lumo into Applications.",
                      )
                    : t(
                        "下载并解压 ZIP，将 Lumo 拖入「应用程序」。",
                        "Download and unzip the ZIP file, then drag Lumo into Applications.",
                      )
                  : t(
                      "下载对应系统的安装包，并按系统提示完成安装。",
                      "Download the installer for your system and follow the installation prompts.",
                    )}
              </li>
              <li>
                {mobile
                  ? t(
                      "在电脑端开启移动连接，使用手机扫描配对码，并在电脑端确认连接。",
                      "Enable mobile connections on your computer, scan the pairing code with your phone, and confirm on your computer.",
                    )
                  : t(
                      "打开 Lumo，连接本机已有的 Agent，即可开始对话。",
                      "Open Lumo, connect an agent installed on your computer, and start a conversation.",
                    )}
              </li>
            </ol>
            {artifact.preview && platform.id === "mac" && (
              <div className="download-macos-help">
                <h3>{t("首次打开被 macOS 拦截？", "Does macOS block Lumo on first launch?")}</h3>
                <p>
                  {t(
                    "当前为未完成 Apple 公证的开发预览版。如果系统提示“无法验证开发者”或“Apple 无法验证此 App 是否包含恶意软件”，请先确认安装包来自 Lumo 下载页，再按以下步骤操作：",
                    "Apple hasn’t notarized this development preview. If macOS says it can’t verify the developer or check the app for malware, confirm the installer came from the Lumo download page before proceeding.",
                  )}
                </p>
                <ol>
                  <li>
                    {t(
                      "将 Lumo 放入「应用程序」，尝试打开一次，然后关闭拦截提示。",
                      "Move Lumo to Applications, try opening it once, then dismiss the alert.",
                    )}
                  </li>
                  <li>
                    {t(
                      "打开苹果菜单 →「系统设置」→「隐私与安全性」。",
                      "Open Apple menu → System Settings → Privacy & Security.",
                    )}
                  </li>
                  <li>
                    {t(
                      "向下滚动到「安全性」，在 Lumo 被阻止的提示旁点击「仍要打开」（部分系统显示为「仍然打开」）。",
                      "Scroll to Security and select Open Anyway next to the message about Lumo.",
                    )}
                  </li>
                  <li>
                    {t(
                      "按系统提示输入登录密码或使用 Touch ID，再点击「打开」。",
                      "Enter your login password or use Touch ID when prompted, then select Open.",
                    )}
                  </li>
                </ol>
                <p>
                  {t(
                    "这个按钮在尝试打开 App 后约一小时内可用；找不到时，请再次尝试打开 Lumo。公司管理的设备可能需要联系管理员。若系统明确提示应用会损坏电脑，请停止安装并核对来源。",
                    "The button is available for about an hour after you try to open the app. If you can’t find it, try opening Lumo again. On a managed device, contact your administrator if needed. If macOS says the app will damage your computer, stop the installation and check the source.",
                  )}
                </p>
              </div>
            )}
            <details>
              <summary>{t("查看文件校验值（SHA-256）", "View file checksum (SHA-256)")}</summary>
              <code>{artifact.sha256}</code>
            </details>
          </div>
        )}
      </section>
      <div className="download-bottom">
        <span>
          <Check size={15} /> {t("使用客户端无需注册账户", "Use the client without an account")}
        </span>
        <Link to="/">
          {t("了解 Lumo 的更多能力", "Explore what Lumo can do")} <ArrowRight size={14} />
        </Link>
      </div>
    </main>
  );
}
