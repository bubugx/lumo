// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import StorageSettings from "../src/components/StorageSettings";
import { call } from "../src/lib/bridge";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    constructor(readonly onmessage: (update: unknown) => void) {}
  },
}));
vi.mock("@lumo/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumo/ui")>()),
  confirmAction: async () => true,
  message: vi.fn(),
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: vi.fn(),
  errorText: String,
  uid: () => crypto.randomUUID(),
}));
vi.mock("../src/lib/computer-workspace", () => ({}));
vi.mock("../src/lib/store", () => ({}));
vi.mock("../src/lib/task-inbox", () => ({}));

test("deleting backups refreshes the displayed backup references", async () => {
  const native = vi.mocked(call);
  let removed = false;
  native.mockImplementation(async <T>(command: string, args?: Record<string, unknown>) => {
    if (command === "clear_storage_directory") {
      removed = true;
      return { removedFiles: 1, reclaimedBytes: 4096, bytesAfter: 0, errors: [] } as T;
    }
    if (command === "storage_inventory") {
      const updates = args!.updates as { onmessage: (update: unknown) => void };
      queueMicrotask(() => {
        updates.onmessage({
          type: "complete",
          data: {
            sessions: [],
            tasks: [],
            groups: removed
              ? []
              : [{ kind: "backups", path: "/sample/backups", bytes: 4096, cleanup: "backups" }],
            warnings: [],
            skipped: 0,
            scannedAt: Date.now(),
            payloadAudit: args?.includeBackupReferences
              ? {
                  currentFiles: 1,
                  backupFiles: removed ? 0 : 2,
                  backupBytes: removed ? 0 : 4096,
                  unclassifiedFiles: 0,
                  unclassifiedBytes: 0,
                }
              : undefined,
          },
        });
      });
    }
    return undefined as T;
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  async function click(label: string) {
    const button = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === label,
    );
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  }
  try {
    await act(() => root.render(createElement(StorageSettings)));
    await click("刷新统计");
    expect(container.textContent).toContain("另有 2 份由备份引用");
    await click("删除备份");
    expect(container.textContent).toContain("另有 0 份由备份引用");
    expect(container.textContent).not.toContain("/sample/backups");
  } finally {
    await act(() => root.unmount());
    native.mockReset();
    vi.unstubAllGlobals();
  }
});
