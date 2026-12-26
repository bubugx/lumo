// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { RemoteAccessSettings } from "../src/components/RemoteSettings";
import { call } from "../src/lib/bridge";
import { createRemote, desktopRemote, mobileRemote } from "../src/lib/remote";
import { useRemoteAccess } from "../src/lib/remote-access";
import { useHub } from "../src/lib/store";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: vi.fn(async () => null),
  errorText: String,
  uid: () => crypto.randomUUID(),
}));

test("settings show approved phones and computers without replaying the enable notification", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const assisted = createRemote("assisted:" + crypto.randomUUID());
  const hosts = [mobileRemote, desktopRemote, assisted];
  try {
    await Promise.all(hosts.map((host) => host.initRemote()));
    useRemoteAccess.setState({ access: { id: "active", accepting: true } });
    await act(() => root.render(createElement(RemoteAccessSettings)));
    expect(document.querySelector(".lumo-message")).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(() => assisted.useRemote.setState({ approved: true }));
    expect(container.textContent).toContain("1 台远程设备已连接");
    await act(() => {
      mobileRemote.useRemote.setState({ approved: true });
      desktopRemote.useRemote.setState({ approved: true });
      assisted.useRemote.setState({ approved: true });
    });
    expect(container.textContent).toContain("3 台远程设备已连接");
    await act(() => mobileRemote.useRemote.setState({ sharing: true }));
    expect(container.textContent).toContain("手机正在控制本机桌面");
    await act(() => mobileRemote.useRemote.setState({ sharing: false }));
    await act(() => assisted.useRemote.setState({ sharing: true }));
    expect(container.textContent).toContain("电脑正在控制本机桌面");
    await act(() => assisted.dispose());
    expect(container.textContent).toContain("2 台远程设备已连接");
    await act(() => {
      mobileRemote.useRemote.setState({ approved: false });
      desktopRemote.useRemote.setState({ approved: false });
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(() => useRemoteAccess.setState({ access: null }));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(document.querySelector(".lumo-message")).toBeNull();
  } finally {
    await act(() => root.unmount());
    hosts.forEach((host) => host.dispose());
    useRemoteAccess.setState({ access: null });
    vi.unstubAllGlobals();
  }
});

test("manually enabling remote access displays one notification that expires", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const native = vi.mocked(call);
  const access = { id: "enabled", accepting: true };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(RemoteAccessSettings)));
    const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    native.mockImplementation(async (command) => {
      if (command === "remote_access_open") throw Error("无法开启远程接入");
      return null;
    });
    await act(() => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(useHub.getState().notice).toContain("无法开启远程接入");
    expect(document.querySelector(".lumo-message-success")).toBeNull();

    native.mockImplementation(
      async <T>(command: string) => (command === "remote_access_open" ? access : null) as T,
    );
    await act(async () => {
      toggle.click();
      await vi.dynamicImportSettled();
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const notices = document.querySelectorAll(".lumo-message");
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toContain("远程协作已开启");

    await vi.advanceTimersByTimeAsync(4500);
    expect(document.querySelector(".lumo-message")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(() => toggle.click());
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector(".lumo-message")).toBeNull();
    expect(native).toHaveBeenCalledWith("remote_access_end", { accessId: access.id });
  } finally {
    await act(() => root.unmount());
    container.remove();
    document.querySelector<HTMLButtonElement>(".lumo-message-close")?.click();
    mobileRemote.dispose();
    desktopRemote.dispose();
    useRemoteAccess.setState({ access: null });
    useHub.getState().notify("");
    native.mockReset();
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
