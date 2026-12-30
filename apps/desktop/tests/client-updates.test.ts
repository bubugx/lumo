import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: vi.fn(),
  errorText: (e: unknown) => String(e),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
import { call } from "../src/lib/bridge";
import { useClientUpdates } from "../src/lib/client-updates";
const available = {
  phase: "available" as const,
  currentVersion: "0.1.0",
  version: "0.1.1",
  notes: "更新说明",
  downloaded: 0,
};
beforeEach(() => {
  vi.clearAllMocks();
  useClientUpdates.setState({
    status: { phase: "idle", currentVersion: "0.1.0", downloaded: 0 },
    opened: false,
    includeBeta: false,
  });
});
describe("client update workflow", () => {
  it("startup check prompts for available release without downloading or installing", async () => {
    vi.mocked(call).mockResolvedValueOnce(available);
    await useClientUpdates.getState().check();
    expect(call).toHaveBeenCalledExactlyOnceWith("client_update_check", { includeBeta: false });
    expect(useClientUpdates.getState().opened).toBe(true);
    useClientUpdates.getState().close();
    expect(useClientUpdates.getState().status.version).toBe("0.1.1");
    expect(useClientUpdates.getState().opened).toBe(false);
  });
  it("opts into beta checks and drops the beta offer if switching back fails", async () => {
    vi.mocked(call).mockResolvedValueOnce({ ...available, version: "0.1.2-beta" });
    await useClientUpdates.getState().check(true, true);
    expect(call).toHaveBeenLastCalledWith("client_update_check", { includeBeta: true });
    expect(useClientUpdates.getState().status.version).toBe("0.1.2-beta");

    vi.mocked(call).mockResolvedValueOnce({ ...available, version: "0.1.2-beta" });
    await useClientUpdates.getState().check();
    expect(call).toHaveBeenLastCalledWith("client_update_check", { includeBeta: true });

    vi.mocked(call).mockRejectedValueOnce(new Error("offline"));
    await useClientUpdates.getState().check(true, false);
    expect(call).toHaveBeenLastCalledWith("client_update_check", { includeBeta: false });
    expect(useClientUpdates.getState()).toMatchObject({
      includeBeta: false,
      status: { phase: "error" },
    });
    expect(useClientUpdates.getState().status.version).toBeUndefined();
  });
  it("download errors remain retryable and duplicate downloads cannot run concurrently", async () => {
    useClientUpdates.setState({ status: available });
    let reject!: (error: Error) => void;
    vi.mocked(call).mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const attempt = useClientUpdates.getState().download();
    await useClientUpdates.getState().download();
    expect(call).toHaveBeenCalledTimes(1);
    reject(new Error("signature rejected"));
    await attempt;
    expect(useClientUpdates.getState().status.phase).toBe("error");
    expect(useClientUpdates.getState().status.version).toBe("0.1.1");
    vi.mocked(call).mockResolvedValueOnce({
      ...available,
      phase: "ready",
      downloaded: 100,
      total: 100,
    });
    await useClientUpdates.getState().download();
    expect(useClientUpdates.getState().status.phase).toBe("ready");
    expect(call).not.toHaveBeenCalledWith("client_update_install");
  });
  it("install requires a downloaded release and failed install preserves ready state for retry", async () => {
    useClientUpdates.setState({ status: available });
    await useClientUpdates.getState().install();
    expect(call).not.toHaveBeenCalled();
    useClientUpdates.setState({ status: { ...available, phase: "ready" }, opened: true });
    vi.mocked(call).mockImplementationOnce(async () => {
      useClientUpdates.getState().close();
      expect(useClientUpdates.getState().opened).toBe(true);
      throw new Error("installation failed");
    });
    await useClientUpdates.getState().install();
    expect(useClientUpdates.getState().status.phase).toBe("ready");
    expect(useClientUpdates.getState().status.error).toContain("installation failed");
  });
  it("returns the local sessions that started before the native installation check", async () => {
    useClientUpdates.setState({ status: { ...available, phase: "ready" }, opened: true });
    const deferred = { activeSessionIds: ["local-session"] };
    vi.mocked(call).mockResolvedValueOnce(deferred);
    await expect(useClientUpdates.getState().install()).resolves.toEqual(deferred);
    expect(call).toHaveBeenCalledExactlyOnceWith("client_update_install");
    expect(useClientUpdates.getState().status).toMatchObject({ phase: "ready", version: "0.1.1" });
    expect(useClientUpdates.getState().status.error).toBeUndefined();
  });
  it("keeps the verified download available when macOS blocks this install location", async () => {
    const ready = { ...available, phase: "ready" as const, downloaded: 100, total: 100 };
    const blocked = { ...ready, installBlocked: { message: "请从「应用程序」打开 Lumo" } };
    vi.mocked(call).mockResolvedValueOnce(blocked);
    await useClientUpdates.getState().check();
    await useClientUpdates.getState().install();
    expect(call).toHaveBeenCalledExactlyOnceWith("client_update_check", { includeBeta: false });
    expect(useClientUpdates.getState().status).toEqual(blocked);
    expect(useClientUpdates.getState().opened).toBe(true);

    vi.mocked(call).mockResolvedValueOnce(ready);
    await useClientUpdates.getState().check(true);
    vi.mocked(call).mockResolvedValueOnce(undefined);
    await useClientUpdates.getState().install();
    expect(call).toHaveBeenLastCalledWith("client_update_install");
    expect(useClientUpdates.getState().status.downloaded).toBe(100);
  });
  it("silent startup failure does not interrupt work; manual checking shows the error", async () => {
    vi.mocked(call).mockRejectedValue(new Error("offline"));
    await useClientUpdates.getState().check();
    expect(useClientUpdates.getState().opened).toBe(false);
    await useClientUpdates.getState().check(true);
    expect(useClientUpdates.getState().opened).toBe(true);
    expect(useClientUpdates.getState().status.error).toContain("offline");
  });
});
