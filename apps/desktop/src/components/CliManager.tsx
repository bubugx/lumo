import { t as translate } from "../lib/i18n";
import { RefreshButton } from "./RefreshButton";
import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Download, ExternalLink, Loader2, MoreHorizontal, Search, X } from "lucide-react";

import { call, errorText, uid } from "../lib/bridge";
import { invalidateAgentDetections, useHub } from "../lib/store";
import { Menu, Select } from "./Select";
import { InstallationProgress } from "./InstallationProgress";
import { DevecoSetup } from "./DevecoSetup";
import { ProviderAccounts } from "./ProviderAccounts";
import type { Agent } from "../lib/types";
import {
  preferredInstallMethod,
  supportsInstallMethod as supports,
} from "../lib/cli-install-methods";

type Method = {
  id: string;
  kind: string;
  label: string;
  systems: string[];
  architectures: string[];
  platformArchitectures?: Record<string, string[]>;
  notice?: string;
  vendorInstall?: { systems?: string[] };
  sourceRecipe?: string;
};
type Installer = { id: string; name: string; documentation: string; methods: Method[] };
type Catalog = {
  catalog: { checkedAt: string; agents: Installer[] };
  system: string;
  architecture: string;
};
type Installed = {
  agentId: string;
  methodId: string;
  managed: boolean;
  version: string;
  homebrew?: { owned: boolean };
  winget?: { owned: boolean };
};
type Discovered = { agentId: string; path: string };
type Inventory = { installations: Installed[]; discovered: Discovered[] };
type Plan = {
  agentId: string;
  methodId: string;
  action: string;
  digest: string;
  packages: Record<string, string>;
  dependencies: Record<string, string>;
  scriptHash?: string;
  nodeRuntime?: { version: string };
  blockers: string[];
  notice: string;
};
const actions: Record<string, string> = {
  get install() {
    return translate("安装", "Install");
  },
  get update() {
    return translate("更新", "Update");
  },
  get remove() {
    return translate("卸载", "Uninstall");
  },
};

// Installation plans and receipts keep the original `kimi` ID. Status and
// login belong to the Kimi Code Agent, including when opening an old receipt.
const runtimeAgentId = (installerId: string) =>
  installerId === "kimi" ? "kimi-code" : installerId;

/** Shared lifecycle UI; only catalog IDs, platform selections and reviewed
 * digests cross IPC. CLI host permissions remain separate from plugin grants. */
export function CliManager({
  onClose,
  initialAgent,
}: {
  onClose: () => void;
  initialAgent?: string;
}) {
  const detections = useHub((s) => s.detections);
  const agents = useHub((s) => s.agents);
  const [setup, setSetup] = useState<{ agent: Agent; launchLogin: boolean }>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [installed, setInstalled] = useState<Installed[]>([]);
  const [discovered, setDiscovered] = useState<Discovered[]>([]);
  const [view, setView] = useState<"available" | "installed">("available");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const runtimeId = runtimeAgentId(selected);
  const installedAgent = agents.find((agent) => agent.id === runtimeId);
  const launchLogin =
    runtimeId !== "deveco" &&
    detections.some((item) => item.id === runtimeId && item.readiness === "login_required");
  const system = catalog?.system || "";
  const architecture = catalog?.architecture || "";
  const [method, setMethod] = useState("");
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("load");
  const [taskId, setTaskId] = useState("");
  const [taskAgent, setTaskAgent] = useState("");
  const [taskDone, setTaskDone] = useState(false);
  const [taskOperation, setTaskOperation] = useState<"install" | "update">("install");
  const running = busy === "execute" || busy === "resume";
  const mounted = useRef(true);
  const request = useRef(0);
  const working = useRef(false);
  const refresh = async () => {
    const inventory = await call<Inventory>("cli_install_inventory", {
      agents: useHub.getState().agents,
    });
    if (mounted.current) {
      setInstalled(inventory.installations);
      setDiscovered(inventory.discovered);
    }
    return inventory;
  };
  useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const [value, inventory, tasks] = await Promise.all([
          call<Catalog>("cli_install_catalog"),
          call<Inventory>("cli_install_inventory", { agents: useHub.getState().agents }),
          call<Array<{ id: string; target: { kind: string; id: string }; phase: string }>>(
            "installation_tasks",
          ),
        ]);
        if (!mounted.current) return;
        setCatalog(value);
        setInstalled(inventory.installations);
        setDiscovered(inventory.discovered);
        const active = tasks.find(
          (t) =>
            t.target.kind === "cli" &&
            !["succeeded", "failed", "cancelled", "interrupted"].includes(t.phase),
        );
        if (active) {
          setTaskId(active.id);
          setTaskAgent(active.target.id);
          setSelected(active.target.id);
          setView(
            inventory.installations.some((item) => item.agentId === active.target.id) ||
              inventory.discovered.some((item) => item.agentId === active.target.id)
              ? "installed"
              : "available",
          );
          setMethod(
            preferredInstallMethod(
              value.catalog.agents.find((item) => item.id === active.target.id)?.methods || [],
              value.system,
              value.architecture,
              inventory.installations.find((item) => item.agentId === active.target.id)?.methodId,
            )?.id || "",
          );
          working.current = true;
          setBusy("resume");
        } else {
          const target = value.catalog.agents.find(
            (item) => item.id === initialAgent || runtimeAgentId(item.id) === initialAgent,
          );
          if (target) {
            const old = inventory.installations.find((item) => item.agentId === target.id);
            setView(
              old || inventory.discovered.some((item) => item.agentId === target.id)
                ? "installed"
                : "available",
            );
            setSelected(target.id);
            setQuery(target.name);
            setMethod(
              preferredInstallMethod(
                target.methods,
                value.system,
                value.architecture,
                old?.methodId,
              )?.id || "",
            );
          }
          setBusy("");
        }
      } catch (e) {
        if (mounted.current) {
          setError(errorText(e));
          setBusy("");
        }
      }
    })();
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, [initialAgent]);
  const agent = catalog?.catalog.agents.find((a) => a.id === selected);
  const record = installed.find((a) => a.agentId === selected);
  const removable = record?.managed || record?.homebrew?.owned || record?.winget?.owned;
  const detection = detections.find((d) => d.id === runtimeId && d.installed);
  const localPath = discovered.find((d) => d.agentId === selected)?.path || detection?.path;
  const hostSelected = system === catalog?.system && architecture === catalog?.architecture;
  const present = new Set([
    ...installed.map((a) => a.agentId),
    ...discovered.map((a) => a.agentId),
  ]);
  // A bundled agent can be used in chat without a standalone CLI to manage.
  const desktopDetected = (id: string) =>
    hostSelected &&
    !present.has(id) &&
    detections.some(
      (d) =>
        d.id === runtimeAgentId(id) &&
        d.desktopBundle &&
        d.installed &&
        d.readiness !== "unavailable",
    );
  const shown =
    catalog?.catalog.agents.filter(
      (a) =>
        ((a.id === selected && a.id === taskAgent) ||
          (view === "available"
            ? !hostSelected || !present.has(a.id)
            : hostSelected && present.has(a.id))) &&
        a.name.toLowerCase().includes(query.trim().toLowerCase()),
    ) || [];
  useEffect(() => {
    if (
      selected &&
      selected !== taskAgent &&
      hostSelected &&
      (view === "available" ? present.has(selected) : !present.has(selected))
    ) {
      request.current++;
      setSelected("");
      setPlan(undefined);
      setBusy((current) => (current === "plan" ? "" : current));
    }
  }, [selected, taskAgent, hostSelected, view, installed, discovered]);
  const methods = agent?.methods.filter((m) => supports(m, system, architecture)) || [];
  const invalidate = () => {
    request.current++;
    setPlan(undefined);
    setError("");
    setTaskId("");
    setTaskAgent("");
    setTaskDone(false);
    if (!working.current) setBusy("");
  };
  const choose = (id: string) => {
    if (working.current) return;
    invalidate();
    setSelected(id);
    const item = catalog?.catalog.agents.find((a) => a.id === id);
    const old = installed.find((a) => a.agentId === id);
    setMethod(
      preferredInstallMethod(item?.methods || [], system, architecture, old?.methodId)?.id || "",
    );
  };
  const inspect = async (action: string) => {
    if (working.current) return;
    const current = ++request.current;
    setBusy("plan");
    setPlan(undefined);
    setError("");
    try {
      const value = await call<Plan>("cli_install_plan", {
        agentId: selected,
        methodId: record?.methodId ?? method,
        action,
        system,
        architecture,
      });
      if (mounted.current && request.current === current) setPlan(value);
    } catch (e) {
      if (mounted.current && request.current === current) setError(errorText(e));
    } finally {
      if (mounted.current && request.current === current) setBusy("");
    }
  };
  const execute = async () => {
    if (!plan || working.current) return;
    working.current = true;
    const id = uid();
    setTaskId(id);
    setTaskAgent(plan.agentId);
    setTaskDone(false);
    setBusy("execute");
    setTaskOperation(plan.action === "update" ? "update" : "install");
    setError("");
    try {
      const result = await call<{ phase: string; detail: string }>("cli_install_execute", {
        taskId: id,
        agentId: plan.agentId,
        methodId: plan.methodId,
        action: plan.action,
        expectedDigest: plan.digest,
      });
      if (result.phase === "cancelled") return;
      if (result.phase !== "succeeded") throw new Error(result.detail);
      invalidateAgentDetections();
      void useHub.getState().detect();
      if (mounted.current) {
        setPlan(undefined);
        await refresh();
        setView(plan.action === "remove" ? "available" : "installed");
      }
    } catch (e) {
      if (mounted.current) setError(errorText(e));
      // Admission can reject before a durable task is created (for example an
      // active login/query). Do not leave an endless preparing spinner for an
      // ID which the host confirms does not exist. Keep actual failed tasks
      // and uncertain transport failures available for progress/diagnostics.
      const receipt = await call<{ id: string } | null>("installation_task", { taskId: id }).catch(
        () => undefined,
      );
      if (mounted.current && receipt === null)
        setTaskId((current) => (current === id ? "" : current));
    } finally {
      working.current = false;
      if (mounted.current) setBusy("");
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content className="modal cli-manager" aria-describedby={undefined}>
          <header>
            <div>
              <Dialog.Title>
                {translate("Agent 安装管理", "Agent Installation Management")}
              </Dialog.Title>
            </div>
            <Dialog.Close
              className="icon-button"
              aria-label={translate("关闭安装管理", "Close Installation Management")}
            >
              <X size={18} />
            </Dialog.Close>
          </header>
          {!catalog && busy && (
            <div role="status">
              <Loader2 className="spin" size={18} />
              {translate("正在读取安装目录", "Reading installation directory")}
            </div>
          )}
          {catalog && (
            <>
              <div className="cli-inventory-toolbar">
                <div
                  className="cli-inventory-tabs"
                  role="group"
                  aria-label={translate("安装列表筛选", "Installation List Filtering")}
                >
                  {(
                    [
                      ["available", translate("可安装", "Available")],
                      ["installed", translate("已安装", "Installed")],
                    ] as const
                  ).map(([value, label]) => (
                    <UiButton
                      key={value}
                      className={view === value ? "active" : ""}
                      aria-pressed={view === value}
                      disabled={running || (value === "installed" && !hostSelected)}
                      onClick={() => {
                        invalidate();
                        setView(value);
                        setSelected("");
                      }}
                    >
                      {label}
                    </UiButton>
                  ))}
                </div>
                <label className="management-search">
                  <Search size={15} />
                  <UiInput
                    aria-label={translate("搜索 Agent 安装列表", "Search Agent Install List")}
                    placeholder={translate("搜索 Agent", "Searching for Agent")}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              </div>
              <div className="cli-manager-body">
                <div
                  className="cli-installer-list"
                  aria-label={translate("官方 Agent 列表", "Official Agent List.")}
                >
                  {shown.map((a) => {
                    const old = installed.find((i) => i.agentId === a.id);
                    const supported = a.methods.some((m) => supports(m, system, architecture));
                    return (
                      <UiButton
                        key={a.id}
                        className={selected === a.id ? "active" : ""}
                        aria-pressed={selected === a.id}
                        disabled={running}
                        onClick={() => choose(a.id)}
                      >
                        <span>{a.name}</span>
                        <small>
                          {view === "installed" ? (
                            <>
                              <Check size={12} />
                              {old?.version ||
                                detections.find((d) => d.id === runtimeAgentId(a.id))?.version ||
                                translate("本机已安装", "This computer is installed")}
                            </>
                          ) : supported && desktopDetected(a.id) ? (
                            translate("已识别桌面版", "Desktop detected")
                          ) : supported ? (
                            translate("可安装", "Available")
                          ) : (
                            translate("所选环境不支持", "Environment not supported")
                          )}
                        </small>
                      </UiButton>
                    );
                  })}
                  {!shown.length && (
                    <Empty
                      size="compact"
                      title={
                        query.trim()
                          ? translate("没有匹配的 Agent", "No match, Agent.")
                          : view === "installed"
                            ? translate(
                                "当前电脑暂无已安装的 Agent",
                                "No installed Agents on current computer",
                              )
                            : translate(
                                "当前列表中的 Agent 均已安装",
                                "The agents in the current list are all installed.",
                              )
                      }
                    />
                  )}
                </div>
                <section className="cli-install-detail">
                  {agent ? (
                    <>
                      <div className="cli-detail-heading">
                        <h3>{agent.name}</h3>
                        <UiButton
                          className="text-button"
                          onClick={() =>
                            void call("browser_external", { url: agent.documentation }).catch((e) =>
                              setError(errorText(e)),
                            )
                          }
                        >
                          <ExternalLink size={14} />
                          {translate("官方文档", "Official documentation")}
                        </UiButton>
                      </div>
                      {view === "available" && methods.length > 0 && desktopDetected(selected) && (
                        <p className="cli-install-current">
                          {translate(
                            "已识别桌面版内置 Agent，可在聊天中选择。如需独立 CLI，可在下方安装。",
                            "You can select the bundled desktop agent in chat. Install the standalone CLI below if needed.",
                          )}
                        </p>
                      )}
                      {record && (
                        <p className="cli-install-current">
                          {record.managed
                            ? translate("Lumo 隔离安装", "Lumo Isolated Install")
                            : agent.methods.find((item) => item.id === record.methodId)?.label ||
                              translate("官方工具管理", "Official Tool Management")}{" "}
                          · {record.version}
                        </p>
                      )}
                      {view === "installed" && (
                        <div className="cli-install-actions">
                          {installedAgent && present.has(selected) && (
                            <UiButton
                              className="secondary"
                              disabled={!!busy}
                              onClick={() => setSetup({ agent: installedAgent, launchLogin })}
                            >
                              {selected === "deveco"
                                ? translate("使用设置", "Use Settings")
                                : launchLogin
                                  ? translate("登录账号", "Login account")
                                  : translate("登录与认证", "Login and authentication")}
                            </UiButton>
                          )}
                          {record && (
                            <UiButton
                              loading={busy === "plan"}
                              className="secondary"
                              disabled={!!busy || !methods.some((m) => m.id === record.methodId)}
                              onClick={() => void inspect("update")}
                            >
                              <Download size={14} />
                              {translate("检查更新计划", "Check the update plan")}
                            </UiButton>
                          )}
                          {removable && (
                            <Menu
                              label={translate("更多操作", "More actions")}
                              trigger={
                                <UiButton
                                  className="secondary icon-button cli-more-button"
                                  disabled={!!busy}
                                  aria-label={translate("更多操作", "More actions")}
                                  title={translate("更多操作", "More actions")}
                                >
                                  <MoreHorizontal size={15} />
                                </UiButton>
                              }
                              items={[
                                {
                                  label: translate("卸载", "Uninstall"),
                                  danger: true,
                                  onSelect: () => void inspect("remove"),
                                },
                              ]}
                            />
                          )}
                        </div>
                      )}
                      {view === "installed" && !record ? (
                        <>
                          <p className="cli-install-current">
                            {translate(
                              "已在本机安装 · 由原安装方式维护",
                              "Already installed on this computer · maintained by the original installation method.",
                            )}
                          </p>
                          {localPath && <code className="cli-external-path">{localPath}</code>}
                          <p className="cli-install-current">
                            {translate(
                              "如需更新或卸载，请使用原包管理器或官方文档。",
                              "If you want to update or unmount, use the original package manager or official document.",
                            )}
                          </p>
                        </>
                      ) : (
                        <>
                          {!record && (
                            <div className="cli-method-action">
                              <Select
                                value={method}
                                label={translate("官方安装方式", "Official Installation Method")}
                                disabled={!!busy}
                                options={methods.map((m) => ({
                                  value: m.id,
                                  label:
                                    m.id === "managed-npm"
                                      ? translate("Lumo 隔离安装", "Lumo Isolated Install")
                                      : m.label,
                                }))}
                                onValueChange={(v) => {
                                  invalidate();
                                  setMethod(v);
                                }}
                              />
                              <UiButton
                                loading={busy === "plan"}
                                className="secondary"
                                disabled={!!busy || !method}
                                onClick={() => void inspect("install")}
                              >
                                <Download size={14} />
                                {translate("检查安装计划", "Check installation plan")}
                              </UiButton>
                            </div>
                          )}
                          {!methods.length && (
                            <p>
                              {translate(
                                "此系统和架构暂没有已适配的官方安装方式。",
                                "This system and architecture do not have an officially adapted installation method yet.",
                              )}
                            </p>
                          )}
                          {record && !record.managed && (
                            <p className="cli-install-current">
                              {record.homebrew?.owned
                                ? translate(
                                    "此包由 Lumo 通过 Homebrew 新安装，可在此更新或卸载；不自动移除依赖。",
                                    "This package is newly installed by Lumo via Homebrew and can be updated or unmounted here; no dependency is automatically removed.",
                                  )
                                : record.winget?.owned
                                  ? translate(
                                      "此包由 Lumo 通过 WinGet 新安装，可在此更新或卸载；仅移除匹配归属的用户便携包。",
                                      "This package is newly installed by Lumo via WinGet and can be updated or unmounted here; only the user matching belongings can be removed.",
                                    )
                                  : translate(
                                      "此版本由官方安装器或系统包管理器维护，卸载请按官方文档操作。",
                                      "This version is maintained by the official installer or system package manager. Uninstalling requires following the official documentation.",
                                    )}
                            </p>
                          )}
                          {(plan || (taskId && taskAgent === selected)) && (
                            <div
                              className="cli-install-review"
                              role="region"
                              aria-label={translate(
                                "CLI 安装确认",
                                "CLI Installation Confirmation",
                              )}
                            >
                              <strong>
                                {plan ? actions[plan.action] : translate("安装", "Install")}{" "}
                                {agent.name}
                              </strong>
                              {plan && (
                                <>
                                  {Object.entries(plan.packages).map(([name, version]) => (
                                    <div className="cli-plan-package" key={name}>
                                      <span>
                                        {name === "sourceRevision"
                                          ? translate("源码提交", "Source code submission")
                                          : name}
                                      </span>
                                      <code>{version}</code>
                                    </div>
                                  ))}
                                  {plan.nodeRuntime && (
                                    <p>
                                      {translate(
                                        "将自动安装私有 Node.js ",
                                        "Private Node.js will be installed automatically ",
                                      )}
                                      {plan.nodeRuntime.version}
                                      {translate(
                                        " 和 npm，无需预装环境。",
                                        " And npm, no need to pre-install the environment.",
                                      )}
                                    </p>
                                  )}
                                  <details className="cli-plan-details">
                                    <summary>
                                      {translate("安装详情", "Installation details")}
                                    </summary>
                                    <p>{plan.notice}</p>
                                    {!!Object.keys(plan.dependencies).length && (
                                      <details>
                                        <summary>
                                          {translate(
                                            "已检查的运行依赖",
                                            "Checked run dependencies",
                                          )}
                                        </summary>
                                        {Object.entries(plan.dependencies).map(([name, path]) => (
                                          <p key={name} title={path}>
                                            {name}
                                            <code>{path}</code>
                                          </p>
                                        ))}
                                      </details>
                                    )}
                                    {plan.scriptHash && (
                                      <details>
                                        <summary>
                                          {translate("官方脚本校验", "Official Script Validation")}
                                        </summary>
                                        <code>{plan.scriptHash}</code>
                                      </details>
                                    )}
                                  </details>
                                  {!!plan.blockers.length && (
                                    <ul className="cli-install-blockers">
                                      {plan.blockers.map((blocker) => (
                                        <li key={blocker}>{blocker}</li>
                                      ))}
                                    </ul>
                                  )}
                                  {(!taskId || taskDone) && (
                                    <UiButton
                                      className="primary"
                                      disabled={!!busy || !!plan.blockers.length}
                                      onClick={() => void execute()}
                                    >
                                      <Check size={14} />
                                      {translate("确认", "Confirm")}
                                      {actions[plan.action]}
                                    </UiButton>
                                  )}
                                </>
                              )}
                              {taskId && taskAgent === selected && (
                                <InstallationProgress
                                  key={taskId}
                                  taskId={taskId}
                                  inline
                                  operation={taskOperation}
                                  onComplete={() => {
                                    setTaskDone(true);
                                    if (busy === "resume") {
                                      working.current = false;
                                      setBusy("");
                                      void refresh()
                                        .then((inventory) => {
                                          if (mounted.current)
                                            setView(
                                              inventory.installations.some(
                                                (item) => item.agentId === selected,
                                              ) ||
                                                inventory.discovered.some(
                                                  (item) => item.agentId === selected,
                                                )
                                                ? "installed"
                                                : "available",
                                            );
                                        })
                                        .catch((e) => {
                                          if (mounted.current) setError(errorText(e));
                                        });
                                      invalidateAgentDetections();
                                      void useHub.getState().detect();
                                    }
                                  }}
                                />
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </>
                  ) : (
                    <Empty size="compact" title={translate("选择一个 Agent", "Select an Agent")} />
                  )}
                </section>
              </div>
            </>
          )}
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <footer>
            <RefreshButton
              className="text-button"
              disabled={!!busy}
              onRefresh={() => refresh().catch((e) => setError(errorText(e)))}
            >
              {translate("刷新安装状态", "Refresh Installation Status")}
            </RefreshButton>
          </footer>
          {setup &&
            (setup.agent.id === "deveco" ? (
              <DevecoSetup agent={setup.agent} onClose={() => setSetup(undefined)} />
            ) : (
              <ProviderAccounts
                agent={setup.agent}
                allowAccountSwitch
                launchLogin={setup.launchLogin}
                onClose={() => setSetup(undefined)}
              />
            ))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
