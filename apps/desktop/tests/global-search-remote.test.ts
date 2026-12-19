// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { GlobalSearch } from "../src/components/GlobalSearch";

const { request, workspace } = vi.hoisted(() => ({
  request: vi.fn(),
  workspace: {
    scopes: { sessions: "all" },
    computers: [{ id: "device", name: "Host", status: "connected" }],
  },
}));
vi.mock("../src/lib/computer-workspace", () => ({
  computerRequest: request,
  useComputerWorkspace: () => workspace,
  computerNavigation: () => ({
    workspaces: [],
    sessions: [{ id: "computer/device/hit", name: "Remote title" }],
  }),
}));
vi.mock("../src/lib/computer-schedules", () => ({
  refreshComputerSchedules: vi.fn(),
  useComputerSchedules: () => ({}),
}));
vi.mock("../src/lib/plugins/overlay", () => ({ preparePluginOverlay: async () => {} }));
vi.mock("../src/components/ComputerScopePicker", () => ({ ComputerIndexStatus: () => null }));
vi.mock("../src/components/Modal", () => ({ Modal: ({ children }) => children }));
vi.mock("../src/lib/store", () => ({
  useHub: Object.assign(() => ({ plugins: [], resources: [], workspaces: [] }), {
    getState: () => ({ sessions: [] }),
  }),
}));

test("replacing a remote search stops pagination and discards pages from changed versions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const search = async (term: string) => {
    await act(async () => {
      const input = container.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, term);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(260));
  };
  try {
    await act(async () =>
      root.render(
        createElement(GlobalSearch, { sessions: [], onClose: vi.fn(), onSelect: vi.fn() }),
      ),
    );
    const page = { items: [{ kind: "session", id: "hit" }], total: 2, version: "a" };
    let finish!: (value: typeof page) => void;
    request
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce({ ...page, version: "b" });
    await search("old-query");
    await search("new-query");
    await act(async () => finish(page));
    expect(request.mock.calls.map(([, , args]) => args)).toEqual([
      { query: "old-query", offset: 0 },
      { query: "new-query", offset: 0 },
      { query: "new-query", offset: 1 },
    ]);
    expect(container.textContent).toContain("Host 未完成搜索");
    expect(container.textContent).not.toContain("Remote title");
  } finally {
    await act(async () => root.unmount());
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
