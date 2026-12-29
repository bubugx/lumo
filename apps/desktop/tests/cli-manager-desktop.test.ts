// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import catalog from "../src-tauri/resources/cli-installers.json";
import { CliManager } from "../src/components/CliManager";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Detection } from "../src/lib/types";

const { hub, call, invalidate } = vi.hoisted(() => ({
  hub: {
    detect: vi.fn(),
    agents: [
      { id: "opencode", name: "OpenCode" },
      { id: "kimi", name: "Kimi" },
      { id: "kimi-code", name: "Kimi Code" },
    ],
    detections: [] as Detection[],
  },
  call: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("../src/lib/store", () => ({
  invalidateAgentDetections: invalidate,
  useHub: Object.assign((select: (state: typeof hub) => unknown) => select(hub), {
    getState: () => hub,
  }),
}));
vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  call,
}));
vi.mock("../src/components/ProviderAccounts", () => ({
  ProviderAccounts: ({ agent }: { agent: { id: string } }) => `Login: ${agent.id}`,
}));

const method = {
  id: "managed-npm",
  kind: "node-package",
  label: "Lumo 隔离安装",
  systems: ["windows"],
  architectures: ["x86_64"],
};
const id = "opencode";
const desktop: Detection = { id, installed: true, desktopBundle: true, readiness: "unknown" };

async function openManager(detection: Detection, discovered = false) {
  hub.detections = [detection];
  call.mockImplementation(async (command) => {
    if (command === "cli_install_catalog")
      return {
        system: "windows",
        architecture: "x86_64",
        catalog: { agents: [{ id, name: "OpenCode", methods: [method] }] },
      };
    if (command === "cli_install_inventory")
      return {
        installations: [],
        discovered: discovered ? [{ agentId: id, path: "D:/bin/opencode.exe" }] : [],
      };
    if (command === "installation_tasks") return [];
    throw new Error(command);
  });
  return renderManager(id);
}

async function renderManager(initialAgent: string) {
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(CliManager, { initialAgent, onClose: vi.fn() }));
  });
  return root;
}

it("rechecks the active runtime even if the inventory refresh fails after installation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = await openManager({ id, installed: false });
  call.mockImplementation(async (command, args) => {
    if (command === "cli_install_plan")
      return { ...args, packages: {}, dependencies: {}, blockers: [], notice: "" };
    if (command === "cli_install_execute") return { phase: "succeeded" };
    if (command === "cli_install_inventory") throw Error("inventory unavailable");
    if (command === "installation_task") return null;
    throw Error(command);
  });
  try {
    for (const title of ["检查安装计划", "确认安装"]) {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent === title);
      expect(button, title).toBeDefined();
      await act(async () => button!.click());
    }
    expect(hub.detect).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledBefore(hub.detect);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  { initialAgent: "kimi-code", installed: false },
  { initialAgent: "kimi-code", installed: true },
  { initialAgent: "kimi", installed: true },
])("shows one Kimi Code installer after upgrade: %o", async ({ initialAgent, installed }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("zh-CN");
  hub.detections = [
    { id: "kimi", installed: true, desktopBundle: true, readiness: "ready" },
    { id: "kimi-code", installed, readiness: "login_required" },
  ];
  const legacy = { agentId: "kimi", methodId: "managed-npm", managed: true, version: "2.10.0" };
  call.mockImplementation(async (command, args) => {
    if (command === "cli_install_catalog")
      return { system: "macos", architecture: "aarch64", catalog };
    if (command === "cli_install_inventory")
      return { installations: installed ? [legacy] : [], discovered: [] };
    if (command === "installation_tasks") return [];
    if (command === "cli_install_plan")
      return { ...args, packages: {}, dependencies: {}, blockers: [], notice: "" };
    throw new Error(command);
  });
  const root = await renderManager(initialAgent);
  const rows = () => document.querySelectorAll(".cli-installer-list button");
  const click = async (text: string) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
    expect(button, text).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain("Kimi Code");
    expect(rows()[0].querySelector("small")?.textContent).toBe(installed ? "2.10.0" : "可安装");
    expect(document.querySelector(".cli-install-detail h3")?.textContent).toBe("Kimi Code");
    if (installed) {
      expect(document.querySelector(".cli-install-current")?.textContent).toContain("2.10.0");
      await click("检查更新计划");
      expect(call).toHaveBeenCalledWith(
        "cli_install_plan",
        expect.objectContaining({ agentId: "kimi", methodId: "managed-npm", action: "update" }),
      );
      await click("登录账号");
      expect(document.body.textContent).toContain("Login: kimi-code");
    } else {
      await click("检查安装计划");
      expect(call).toHaveBeenCalledWith(
        "cli_install_plan",
        expect.objectContaining({
          agentId: "kimi",
          methodId: "official-installer",
          action: "install",
        }),
      );
    }
    await click(installed ? "可安装" : "已安装");
    expect(rows()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    await setLanguagePreference("system");
    vi.unstubAllGlobals();
  }
});

it.each(["zh-CN", "en"] as const)(
  "distinguishes a desktop agent from an optional CLI (%s)",
  async (locale) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await setLanguagePreference(locale);
    const root = await openManager(desktop);
    try {
      const row = document.querySelector(".cli-installer-list button");
      expect(row?.textContent).toContain(locale === "en" ? "Desktop detected" : "已识别桌面版");
      const detail = document.querySelector(".cli-install-detail");
      expect(detail?.textContent).toContain(locale === "en" ? "standalone CLI" : "独立 CLI");
      expect(detail?.textContent).toContain(
        locale === "en" ? "Lumo Isolated Install" : "Lumo 隔离安装",
      );
      expect(detail?.textContent).toContain(
        locale === "en" ? "Check installation plan" : "检查安装计划",
      );
      expect(call).not.toHaveBeenCalledWith("cli_install_execute", expect.anything());
    } finally {
      await act(async () => root.unmount());
      await setLanguagePreference("system");
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  [{ ...desktop, installed: false }, false],
  [{ ...desktop, readiness: "unavailable" }, false],
  [{ id, installed: true }, false],
  [desktop, true],
] as const)(
  "keeps repair and standalone CLI actions for %j (discovered %s)",
  async (detection, discovered) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = await openManager(detection, discovered);
    try {
      const dialog = document.querySelector(".cli-manager");
      expect(dialog?.textContent).not.toContain("已识别桌面版");
      expect(dialog?.textContent).toContain(discovered ? "D:/bin/opencode.exe" : "检查安装计划");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
