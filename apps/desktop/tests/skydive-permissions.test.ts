import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function permissions(platform: string, desktop = true) {
  vi.stubGlobal("navigator", { platform });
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
    const { skydivePermissionNotice, permissionNames } = await permissions(platform);
    expect(skydivePermissionNotice).toContain("未内置 Skydive 桌面执行器");
    expect(skydivePermissionNotice).not.toContain("由 macOS 授权");
    expect(skydivePermissionNotice).toContain("完全访问权限");
    expect(permissionNames["computer.control"]).not.toContain("优先使用 Skydive");
  },
);

test("keeps the macOS permission warning and does not infer a remote host from the browser", async () => {
  const mac = await permissions("MacIntel");
  expect(mac.skydivePermissionNotice).toContain("由 macOS 授权");
  expect(mac.permissionNames["computer.control"]).toContain("优先使用 Skydive");
  vi.resetModules();
  const browser = await permissions("Win32", false);
  expect(browser.skydivePermissionNotice).toBe(mac.skydivePermissionNotice);
});
