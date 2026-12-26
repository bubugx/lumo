import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function permissions(platform: string, desktop = true, language = "zh-CN") {
  vi.stubGlobal("navigator", { platform, language });
  vi.stubGlobal("isTauri", desktop);
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    },
  });
  return import("../src/lib/plugin-permissions");
}

test.each(["Win32", "Linux x86_64"])(
  "explains the missing Skydive executor on %s",
  async (platform) => {
    const { skydivePermissionNotice, permissionName } = await permissions(platform);
    expect(skydivePermissionNotice()).toContain("未内置 Skydive 桌面执行器");
    expect(skydivePermissionNotice()).not.toContain("由 macOS 授权");
    expect(skydivePermissionNotice()).toContain("完全访问权限");
    expect(permissionName("computer.control")).toContain("不支持 Skydive 桌面操作");
    expect(permissionName("skydive.voice")).toContain("不支持 Skydive 语音指令浮层");
  },
);

test("explains both restrictions in English and preserves unrelated permission names", async () => {
  const { skydivePermissionNotice, permissionName } = await permissions("Win32", true, "en-US");
  expect(skydivePermissionNotice()).toContain("no built-in Skydive desktop executor");
  expect(skydivePermissionNotice()).toContain("full access");
  expect(permissionName("computer.control")).toContain("unavailable");
  expect(permissionName("skydive.voice")).toContain("unavailable");
  expect(permissionName("unknown")).toBe("unknown");
});

test("keeps the macOS permission warning and does not infer a remote host from the browser", async () => {
  const mac = await permissions("MacIntel");
  expect(mac.skydivePermissionNotice()).toContain("由 macOS 授权");
  expect(mac.permissionName("computer.control")).toContain("优先使用 Skydive");
  vi.resetModules();
  const browser = await permissions("Win32", false);
  expect(browser.skydivePermissionNotice()).toBe(mac.skydivePermissionNotice());
});
