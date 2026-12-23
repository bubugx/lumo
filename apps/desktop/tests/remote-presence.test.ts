// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { RemoteAccessIndicator } from "../src/components/RemoteSettings";
import { createRemote, desktopRemote, mobileRemote } from "../src/lib/remote";
import { useRemoteAccess } from "../src/lib/remote-access";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: vi.fn(async () => null),
  errorText: String,
  uid: () => crypto.randomUUID(),
}));

test("the remote indicator counts approved phones, direct and assisted computers until disconnect", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const assisted = createRemote("assisted:" + crypto.randomUUID());
  const hosts = [mobileRemote, desktopRemote, assisted];
  try {
    await Promise.all(hosts.map((host) => host.initRemote()));
    useRemoteAccess.setState({ access: { id: "active", accepting: true } });
    await act(() => root.render(createElement(RemoteAccessIndicator)));
    expect(container.textContent).toContain("远程接入待连接");
    await act(() => assisted.useRemote.setState({ approved: true }));
    expect(container.textContent).toContain("1 台远程设备已连接");
    await act(() => {
      mobileRemote.useRemote.setState({ approved: true });
      desktopRemote.useRemote.setState({ approved: true });
      assisted.useRemote.setState({ approved: true });
    });
    expect(container.textContent).toContain("3 台远程设备已连接");
    await act(() => assisted.dispose());
    expect(container.textContent).toContain("2 台远程设备已连接");
    await act(() => {
      mobileRemote.useRemote.setState({ approved: false });
      desktopRemote.useRemote.setState({ approved: false });
    });
    expect(container.textContent).toContain("远程接入待连接");
    await act(() => useRemoteAccess.setState({ access: null }));
    expect(container.textContent).toBe("");
  } finally {
    await act(() => root.unmount());
    hosts.forEach((host) => host.dispose());
    useRemoteAccess.setState({ access: null });
    vi.unstubAllGlobals();
  }
});
