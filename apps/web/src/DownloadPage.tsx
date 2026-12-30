import { ProductShot } from "./ProductShot";
import { useMotion } from "@lumo/ui";
import { Button as UiButton } from "@lumo/web-shared/primitives";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Monitor, Smartphone, Check, ArrowRight } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { detectPlatform, linuxDownloadFormats, platforms, suggestedVariant } from "./platform.ts";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { useWebsiteLanguage } from "./language";
import headlessCLI from "../../../docs/assets/user-guide/headless-cli.png";
import "./download.less";

// A phone scanning a local preview cannot open the developer machine’s loopback address.
const localPreview =
  import.meta.env.DEV && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const mobileOrigin = localPreview ? "https://lumo.org.cn" : location.origin;
const iosPath = localPreview ? mobileOrigin + "/mobile/" : "/mobile/";

function hasHeadlessCli(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.\d+(?:-|$)/.exec(version);
  return Boolean(match && (Number(match[1]) > 0 || Number(match[2]) >= 4));
}

export default function DownloadPage({ mobileOnly = false }) {
  const { locale, t } = useWebsiteLanguage();
  const motion = useMotion();
  const previewRef = useRef<HTMLDivElement>(null);
  const [detected, setDetected] = useState(() => detectPlatform(navigator));
  const [selection, setSelection] = useState(() => {
    const selected = new URLSearchParams(window.location.search).get("platform");
    return platforms.some((p) => p.variants.some((v) => v.id === selected)) ? selected : null;
  });
  const [qr, setQr] = useState<{ url: string; image: string } | null>(null);
  const [linuxFormat, setLinuxFormat] = useState(
    () => new URLSearchParams(window.location.search).get("package") ?? "appimage",
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const previewRequested = !mobileOnly && searchParams.get("channel") === "beta";
  const [release, setRelease] = useState(null);
  const [previewRelease, setPreviewRelease] = useState(null);
  const preview = previewRequested && previewRelease !== undefined && previewRelease?.length !== 0;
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
    const load = (file: string) =>
      fetch(`/downloads/${file}.json`, {
        cache: "no-cache",
        signal: controller.signal,
      }).then(async (response) => {
        if (!response.ok) throw new Error("Release manifest unavailable");
        const data = await response.json();
        if (!Array.isArray(data.artifacts)) throw new Error("Invalid release manifest");
        return data.artifacts.flatMap((item) => {
          const url = clientDownloadURL(item);
          return url ? [{ ...item, url }] : [];
        });
      });
    load("latest")
      .then(setRelease)
      .catch((error) => {
        if (error.name !== "AbortError") setLoadError(true);
      });
    if (!mobileOnly)
      load("preview")
        .then(setPreviewRelease)
        .catch((error) => {
          if (error.name !== "AbortError") setPreviewRelease(undefined);
        });
    return () => controller.abort();
  }, [mobileOnly]);
  useEffect(() => {
    if (previewRequested && previewRelease?.length === 0)
      setSearchParams(
        (current) => {
          current.delete("channel");
          return current;
        },
        { replace: true },
      );
  }, [previewRequested, previewRelease, setSearchParams]);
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
  const linux = platform.id === "linux";
  const available = preview ? previewRelease : release;
  const legacyLinuxPackages =
    linux && available?.some((item) => item.platform === `${selected}-rpm`);
  const linuxFormats = linux
    ? Object.entries(linuxDownloadFormats).flatMap(([id, label]) => {
        const artifact = available?.find((item) => item.platform === `${selected}-${id}`);
        const desktop = id === "appimage" || id === "rpm" || (id === "deb" && legacyLinuxPackages);
        return artifact ? [{ id, label, artifact, desktop }] : [];
      })
    : [];
  const linuxPackage = linuxFormats.find(({ id }) => id === linuxFormat) ?? linuxFormats[0];
  const linuxServer = linux && !linuxPackage?.desktop;
  const artifact = linux
    ? linuxPackage?.artifact
    : available?.find((item) => item.platform === selected);
  const mobile = ["ios", "android"].includes(platform.id);
  const includesCli = !mobile && artifact && hasHeadlessCli(artifact.version);
  const previewCli =
    !mobile &&
    !preview &&
    !includesCli &&
    previewRelease?.find(
      (item) =>
        hasHeadlessCli(item.version) &&
        (linux ? item.platform === `${selected}-appimage` : item.platform === selected),
    );
  const previewParams = new URLSearchParams({ platform: selected, channel: "beta" });
  if (linux) previewParams.set("package", "appimage");
  const previousMobile = useRef(mobile);
  useLayoutEffect(() => {
    const changed = previousMobile.current !== mobile;
    previousMobile.current = mobile;
    if (!changed || !motion) return;

    const animation = previewRef.current?.animate?.([{ opacity: 0.5 }, { opacity: 1 }], {
      duration: 160,
      easing: "ease-out",
    });
    return () => animation?.cancel();
  }, [mobile, motion]);

  const iosWeb = platform.id === "ios";
  const qrArtifact = mobile ? artifact : null;
  const mobileURL = iosWeb
    ? new URL(iosPath, mobileOrigin).href
    : qrArtifact
      ? new URL(qrArtifact.url, mobileOrigin).href
      : "";
  useEffect(() => {
    let active = true;
    if (!mobileURL) return;
    import("qrcode")
      .then(({ default: qrCode }) =>
        qrCode.toDataURL(mobileURL, { width: 312, margin: 4, errorCorrectionLevel: "M" }),
      )
      .then((image) => {
        if (active) setQr({ url: mobileURL, image });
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
      data-mobile={mobile}
      aria-label={mobileOnly ? t("移动连接", "Mobile connection") : t("下载 Lumo", "Download Lumo")}
    >
      <section
        className="download-panel"
        aria-label={t("选择客户端下载版本", "Choose a client version")}
      >
        <div
          className={mobileOnly ? "download-client" : "download-client download-client-switchable"}
        >
          <div className="download-client-copy">
            <h1>
              {mobileOnly
                ? t("从手机连接 Lumo", "Connect from your phone")
                : `Lumo for ${platform.name}`}
            </h1>
            <p>
              {mobile
                ? t(
                    "在手机上继续对话、查看任务进度、确认授权。执行任务时，保持电脑端在线。",
                    "Continue conversations, check tasks and approve requests on your phone. Keep your computer online while it works.",
                  )
                : linuxServer
                  ? t(
                      "在 Linux 上运行 Lumo Server，通过终端或已配对的设备管理项目和执行任务。",
                      "Run Lumo Server on Linux and manage projects and tasks from a terminal or a paired device.",
                    )
                  : t(
                      "安装桌面客户端，连接你已有的 Agent 和本地项目。无需注册 Lumo 账户。",
                      "Connect your existing agents and local projects in the desktop app. No Lumo account required.",
                    )}
            </p>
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
                {linux && (
                  <>
                    {" "}
                    {t("使用", "Run")} <code>uname -m</code> {t("确认。", "to check.")}
                  </>
                )}
              </p>
            )}
            {linuxFormats.length > 1 && (
              <div
                className="download-architectures"
                role="group"
                aria-label={t("安装包格式", "Package format")}
              >
                {linuxFormats.map(({ id, label, desktop }) => (
                  <UiButton
                    key={id}
                    aria-pressed={linuxPackage.id === id}
                    onClick={() => setLinuxFormat(id)}
                  >
                    {label} · {desktop ? t("桌面版", "Desktop") : "Server"}
                  </UiButton>
                ))}
              </div>
            )}
            {!mobileOnly && previewRelease?.length > 0 && (
              <div
                className="download-architectures"
                role="group"
                aria-label={t("发布通道", "Release channel")}
              >
                <UiButton
                  aria-pressed={!preview}
                  onClick={() =>
                    setSearchParams((old) => {
                      old.delete("channel");
                      return old;
                    })
                  }
                >
                  {t("稳定版", "Stable")}
                </UiButton>
                <UiButton
                  aria-pressed={preview}
                  onClick={() =>
                    setSearchParams((old) => {
                      old.set("channel", "beta");
                      return old;
                    })
                  }
                >
                  {t("Beta 预览版", "Beta preview")}
                </UiButton>
              </div>
            )}
            {iosWeb ? (
              <UiButton asChild variant="default" size="lg" className="download-action">
                <a href={iosPath}>
                  <Smartphone size={17} /> {t("打开 iOS 网页版", "Open the iOS web app")}
                </a>
              </UiButton>
            ) : artifact ? (
              <>
                <UiButton asChild variant="default" size="lg" className="download-action">
                  <a href={artifact.url} download>
                    <Download size={17} />
                    {linuxPackage
                      ? linuxServer
                        ? t("下载 Linux Server", "Download Linux Server")
                        : t("下载 Linux 桌面版", "Download for Linux Desktop")
                      : t(`下载 ${platform.name} 版`, `Download for ${platform.name}`)}
                    {variantLabel !== platform.name && ` · ${variantLabel}`}
                    {linuxPackage && ` · ${linuxPackage.label}`}
                  </a>
                </UiButton>
                <div className="download-file-meta">
                  v{artifact.version} · {artifact.preview ? t("预览版 · ", "Preview · ") : ""}
                  {new Intl.NumberFormat(locale, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }).format(artifact.bytes / 1048576)}{" "}
                  MB · {linuxPackage?.label ?? artifact.url.split(".").pop().toUpperCase()}
                </div>
                {includesCli && (
                  <p className="download-compatibility">
                    {t(
                      "内置 Headless CLI，可用 host 和 connect 命令。",
                      "Includes the Headless CLI with host and connect commands.",
                    )}{" "}
                    <Link to="/docs/guide/headless">{t("查看使用指南", "CLI guide")}</Link>
                  </p>
                )}
              </>
            ) : (
              <div className="download-unavailable" role="status">
                {!preview && loadError
                  ? t(
                      "暂时无法获取下载信息，请稍后重新打开本页。",
                      "Download information couldn’t be loaded. Reload this page in a moment.",
                    )
                  : !available
                    ? t("正在获取可用版本…", "Checking available versions…")
                    : t(
                        "此版本正在准备中，暂未开放下载。",
                        "This version isn’t available to download yet.",
                      )}
              </div>
            )}
            {previewCli && (
              <p className="download-compatibility">
                {artifact
                  ? t(
                      `v${artifact.version} 早于 Headless CLI 的引入版本。`,
                      `v${artifact.version} predates the Headless CLI.`,
                    )
                  : t(
                      "此平台的 Headless CLI 随 Beta 提供。",
                      "The Headless CLI for this platform is available in Beta.",
                    )}{" "}
                <Link to={{ search: `?${previewParams}` }}>
                  {t(
                    `查看含 Headless CLI 的 v${previewCli.version}`,
                    `Get v${previewCli.version} with the Headless CLI`,
                  )}
                </Link>
              </p>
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

            {mobileURL && (
              <div className="download-qr">
                <div className="download-qr-code">
                  {qr?.url === mobileURL && (
                    <img
                      src={qr.image}
                      width="112"
                      height="112"
                      alt={
                        iosWeb
                          ? t("扫码打开 iOS 网页版", "QR code for the iOS web app")
                          : t("扫码下载 Android 安装包", "QR code for the Android installer")
                      }
                    />
                  )}
                </div>
                <div>
                  <strong>
                    {iosWeb
                      ? t("扫码打开网页版", "Scan to open the web app")
                      : t("扫码下载安装包", "Scan to download the app")}
                  </strong>
                  <p>
                    {t(
                      "安装或打开后，再扫描电脑端生成的配对码。",
                      "Once the app is open, scan the pairing code generated on your computer.",
                    )}
                  </p>
                </div>
              </div>
            )}
          </div>
          <div ref={previewRef} className={mobile ? "phone-stage" : "download-art"}>
            {mobile ? (
              <ProductShot
                name="mobile"
                eager
                sizes="(max-width: 380px) 65vw, 264px"
                alt={t(
                  "配对后在手机上查看项目会话和 Agent 回复",
                  "Project conversation and agent reply on a paired phone",
                )}
              />
            ) : linuxServer ? (
              <img
                className="download-terminal"
                src={headlessCLI}
                alt={t(
                  "终端中的 Headless Host 启动、状态与停止命令",
                  "Headless Host start, status, and stop commands in a terminal",
                )}
              />
            ) : (
              <ProductShot
                name="first-start"
                eager
                alt={t("Lumo 的首次启动界面", "First launch of Lumo")}
              />
            )}
          </div>
        </div>
        {mobile && (
          <section className="pairing-guide">
            <div>
              <h2>{t("配对你的电脑", "Pair your computer")}</h2>
              <ol>
                <li>
                  {t(
                    "打开电脑端「设置 → 设备与协作 → 移动端连接」，点「生成手机二维码」。",
                    "On your computer, open Settings → Devices & collaboration → Mobile connection and generate a pairing QR code.",
                  )}
                </li>
                <li>
                  {t(
                    "在手机上打开「设备」，点「扫码连接」并允许使用相机，然后扫描电脑上的二维码。已配对过其他电脑时，点「添加设备」。",
                    "On your phone, open Devices, tap Scan to connect, and allow camera access to scan the code. If you have already paired a computer, tap Add device.",
                  )}
                </li>
                <li>
                  {t(
                    "在电脑上核对设备并确认。保持电脑在线，手机就可以继续原会话。",
                    "Confirm the device on your computer. Leave it online to continue the conversation from your phone.",
                  )}
                </li>
              </ol>
              <Link to="/docs/guide/mobile">
                {t("阅读连接指南", "Read the pairing guide")} <ArrowRight size={16} />
              </Link>
            </div>
            <div className="pairing-shots">
              <ProductShot
                name="device-pairing"
                alt={t("电脑端的配对码生成入口", "Generate a pairing code on the desktop")}
              />
              <ProductShot
                name="pairing"
                alt={t("手机端的扫码连接入口", "Scan to connect on your phone")}
              />
            </div>
          </section>
        )}
        {mobile && !iosWeb && artifact && (
          <details className="mobile-checksum">
            <summary>
              {t("查看安装包校验值（SHA-256）", "View installer checksum (SHA-256)")}
            </summary>
            <code>{artifact.sha256}</code>
          </details>
        )}
        {linux && !linuxServer ? (
          <div className="download-installation">
            <h2>{t("安装与启动", "Install and start")}</h2>
            <p>
              {linuxPackage.id === "appimage"
                ? t(
                    "从 Lumo 0.4.4 起，AppImage 支持 Ubuntu 22.04 或兼容的 Linux 图形桌面。为文件添加执行权限后打开，直接运行需要 FUSE。",
                    "Starting with Lumo 0.4.4, the AppImage supports Ubuntu 22.04 or a compatible Linux desktop. Make the file executable before opening it. Running it directly requires FUSE.",
                  )
                : linuxPackage.id === "rpm"
                  ? t("在 Fedora 上使用 dnf 安装 RPM。", "Install the RPM with dnf on Fedora.")
                  : t(
                      "在 Debian 或 Ubuntu 上使用 apt 安装 DEB。",
                      "Install the DEB with apt on Debian or Ubuntu.",
                    )}
            </p>
            {linuxPackage.id === "appimage" && (
              <>
                <p>
                  {t("在终端用实际文件名替换 ", "In a terminal, replace ")}
                  <code>FILE.AppImage</code>
                  {t(
                    "。查看 CLI 命令可运行 ",
                    " with the downloaded filename. To see the CLI commands, run ",
                  )}
                  <code>./FILE.AppImage --help</code>
                  {t("。", ".")}
                </p>
                <Link to="/docs/guide/headless">
                  {t("查看 AppImage 安装与命令行指南", "AppImage installation and CLI guide")}
                </Link>
              </>
            )}
          </div>
        ) : linuxServer ? (
          <div className="download-installation">
            <h2>{t("安装与启动", "Install and start")}</h2>
            {linuxPackage && (
              <p>
                {linuxPackage.id === "deb"
                  ? t(
                      "Ubuntu 24.04 或兼容的 Debian 系统可用 apt 安装 DEB。包内含 systemd 用户服务。",
                      "Install the DEB with apt on Ubuntu 24.04 or a compatible Debian system. It includes a systemd user service.",
                    )
                  : t(
                      "解压 tar.gz 后，可在终端运行 ./lumo serve，无需管理员权限。",
                      "Extract the tar.gz and run ./lumo serve in a terminal without administrator access.",
                    )}
              </p>
            )}
            <p>
              {t(
                "在 Linux 执行机器上运行 uname -m。x86_64 选择 x86-64，aarch64 选择 ARM64。独立 Server 需要 glibc 2.39 或更新版本。",
                "Run uname -m on the Linux host. Choose x86-64 for x86_64 or ARM64 for aarch64. Lumo Server requires glibc 2.39 or later.",
              )}
            </p>
            <p>
              {t("独立 Server 安装后，可用 ", "After installing Lumo Server, use ")}
              <code>lumo serve</code>
              {t(" 在当前终端运行，或用 ", " to run it in the current terminal, or ")}
              <code>lumo host start</code>
              {t(" 后台常驻。用 ", " to start it in the background. Use ")}
              <code>lumo connect</code>
              {t(
                " 连接本机实例，桌面和手机经由原有配对入口连接。",
                " to reach the local instance. Desktop and mobile connect through their usual pairing flow.",
              )}
            </p>
            <Link to="/docs/guide/headless">
              {t(
                "查看 Linux 安装与 Headless CLI 指南",
                "Read the Linux installation and Headless CLI guide",
              )}
              <ArrowRight size={15} />
            </Link>
          </div>
        ) : (
          !mobile &&
          artifact && (
            <div className="download-installation">
              <h2>{t("安装与开始", "Install and get started")}</h2>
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
                  {t(
                    "打开 Lumo，连接本机已有的 Agent，即可开始对话。",
                    "Open Lumo, connect an agent installed on your computer, and start a conversation.",
                  )}
                </li>
              </ol>
            </div>
          )
        )}
      </section>
      <div className="download-bottom">
        <Link to={mobileOnly ? "/download" : "/connect"}>
          {mobileOnly
            ? t("下载桌面端", "Download the desktop app")
            : t("查看移动连接说明", "Connect your phone")}
          <ArrowRight size={15} />
        </Link>
        <Link to="/docs/guide/install">
          {t("安装与连接 Agent", "Install and connect agents")}
          <ArrowRight size={15} />
        </Link>
      </div>
    </main>
  );
}
