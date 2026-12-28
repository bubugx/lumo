export interface PlatformHints {
  platform?: string;
  architecture?: string;
  bitness?: string;
  platformVersion?: string;
}
export const linuxDownloadFormats = {
  appimage: "AppImage",
  deb: "DEB",
  "tar-gz": "tar.gz",
  rpm: "RPM",
} as const;
export interface PlatformNavigator {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: {
    platform?: string;
    getHighEntropyValues(hints: string[]): Promise<PlatformHints>;
  };
}
// Browsers often mask CPU / OS versions (notably Apple Silicon Safari).
// Only use high-entropy hints to identify desktop architecture reliably.
export function detectPlatform(nav: PlatformNavigator, hints: PlatformHints = {}) {
  const ua = nav.userAgent || "";
  const platform = hints.platform || nav.userAgentData?.platform || nav.platform || "";
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(platform) && nav.maxTouchPoints > 1);
  const os = ios
    ? "ios"
    : /Android/i.test(ua + platform)
      ? "android"
      : /Mac/i.test(platform + ua)
        ? "mac"
        : /Win/i.test(platform + ua)
          ? "windows"
          : /Linux/i.test(platform + ua)
            ? "linux"
            : "unknown";
  const arch = /arm/i.test(hints.architecture || "")
    ? "arm64"
    : /x86/i.test(hints.architecture || "") && hints.bitness === "64"
      ? "x64"
      : null;
  const windowsVersion =
    os === "windows" && hints.platformVersion
      ? Number(hints.platformVersion.split(".")[0]) >= 13
        ? " 11"
        : Number(hints.platformVersion.split(".")[0]) >= 1
          ? " 10"
          : ""
      : "";
  return {
    os,
    arch,
    label: {
      mac: "macOS",
      windows: `Windows${windowsVersion}`,
      linux: "Linux",
      ios: "iOS / iPadOS",
      android: "Android",
      unknown: "Unknown",
    }[os],
  };
}

export const platforms = [
  {
    id: "mac",
    name: "macOS",
    variants: [
      {
        id: "mac-arm64",
        label: ["Apple 芯片", "Apple silicon"],
        requirement: ["macOS 12 或更高版本 · M 系列芯片", "macOS 12 or later · M-series chip"],
      },
      {
        id: "mac-x64",
        label: ["Intel 芯片", "Intel chip"],
        requirement: ["macOS 12 或更高版本 · Intel 芯片", "macOS 12 or later · Intel chip"],
      },
    ],
  },
  {
    id: "windows",
    name: "Windows",
    variants: [
      {
        id: "windows-x64",
        label: ["x64", "x64"],
        requirement: ["Windows 10 或更高版本 · x64 处理器", "Windows 10 or later · x64 processor"],
      },
    ],
  },
  {
    id: "linux",
    name: "Linux",
    variants: [
      {
        id: "linux-x64",
        label: ["x86-64", "x86-64"],
        requirement: ["64 位 Linux · x86_64 处理器", "64-bit Linux · x86_64 processor"],
      },
      {
        id: "linux-arm64",
        label: ["ARM64", "ARM64"],
        requirement: ["64 位 Linux · aarch64 处理器", "64-bit Linux · aarch64 processor"],
      },
    ],
  },
  {
    id: "ios",
    name: "iOS",
    variants: [
      {
        id: "ios",
        label: ["iPhone / iPad", "iPhone / iPad"],
        requirement: [
          "适用于 iPhone / iPad，使用 Safari 打开网页版",
          "For iPhone and iPad · Open the web app in Safari",
        ],
      },
    ],
  },
  {
    id: "android",
    name: "Android",
    variants: [
      {
        id: "android",
        label: ["Android", "Android"],
        requirement: [
          "Android 7 或更高版本 · ARM64 处理器",
          "Android 7 or later · ARM64 processor",
        ],
      },
    ],
  },
] as const;

export function suggestedVariant(detected) {
  if (detected.os === "mac") return detected.arch === "x64" ? "mac-x64" : "mac-arm64";
  if (detected.os === "windows") return "windows-x64";
  if (detected.os === "linux") return detected.arch === "arm64" ? "linux-arm64" : "linux-x64";
  return ["ios", "android"].includes(detected.os) ? detected.os : "mac-arm64";
}
