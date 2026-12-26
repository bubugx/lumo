import { t as translate } from "../lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@lumo/ui";
import { ArrowRight, BookOpen, Download, RefreshCw, Sparkles } from "lucide-react";
import { useHub, refreshAgentDetections } from "../lib/store";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { agentSelection, lastAgentSelection, rememberAgentSelection } from "../lib/agent-selection";
import { agentDetectionKey } from "../lib/agent-detection";
import { instanceAgent, supportsInstances } from "../lib/provider-instances";
import {
  canStartLaunch,
  detectedLaunchAgents,
  inspectLaunchSelection,
  recommendedLaunchSelection,
  supportsCustomModel,
  type LaunchSelection,
  type LaunchState,
} from "../lib/launch-selection";
import { loadOnboardingProgress, saveOnboardingProgress, useOnboarding } from "../lib/onboarding";
import type { Agent, Detection, Profile } from "../lib/types";
import { CliManager } from "./CliManager";
import { ProviderAccounts } from "./ProviderAccounts";
import { ModelProfileForm } from "./ModelProfileForm";
import { FeatureTour } from "./FeatureTour";
import { SetupConnection } from "./SetupConnection";
import { SetupImport } from "./SetupImport";
import "../setup-guide.less";

function localLaunchState({
  agents,
  detections,
  profiles,
  providerInstances,
}: LaunchState): LaunchState {
  return {
    agents: agents.filter((agent) => agent.protocol !== "a2a"),
    detections,
    profiles,
    providerInstances,
  };
}

export function Onboarding({ onClose }: { onClose: () => void }) {
  const s = useHub();
  const { progress, loaded, error: storageError } = useOnboarding();
  const [requestedChoice, setChoice] = useState<LaunchSelection>({ agentId: "", profileId: "" });
  const [panel, setPanel] = useState<"install" | "tour" | "import">();
  const [installAgentId, setInstallAgentId] = useState<string>();
  const [account, setAccount] = useState<{ agent: Agent; choice: LaunchSelection }>();
  const [model, setModel] = useState<{ profile: Profile; choice: LaunchSelection }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [accountChecks, setAccountChecks] = useState<Record<string, Detection>>({});
  const dialog = useRef<HTMLDivElement>(null);
  const acting = useRef(false);
  const request = useRef(0);
  const local = localLaunchState(s);
  const detected = detectedLaunchAgents(local);
  const choice =
    detected.length && !detected.some(({ agent }) => agent.id === requestedChoice.agentId)
      ? recommendedLaunchSelection(local) || { agentId: detected[0].agent.id, profileId: "" }
      : requestedChoice;
  const agent = local.agents.find((item) => item.id === choice.agentId);
  let accountKey = "";
  try {
    if (agent)
      accountKey = agentDetectionKey(
        instanceAgent(agent, s.providerInstances, choice.providerInstanceId),
      );
  } catch {
    /* The connection view explains a removed account. */
  }
  const accountDetection = detected.some(({ agent }) => agent.id === choice.agentId)
    ? accountChecks[accountKey]
    : undefined;
  const status = inspectLaunchSelection(local, choice, accountDetection);
  const apiNeedsConfiguration = Boolean(choice.profileId) && status.state === "configure";
  const apiNeedsAgent = apiNeedsConfiguration && !supportsCustomModel(agent?.protocol);
  const act = (operation: () => Promise<void>) => {
    if (acting.current) return;
    acting.current = true;
    setError("");
    setBusy(true);
    void operation()
      .catch((error) => setError(errorText(error)))
      .finally(() => {
        acting.current = false;
        setBusy(false);
      });
  };
  const refresh = async () => {
    const current = ++request.current;
    await refreshAgentDetections();
    if (agent && choice.providerInstanceId && accountKey) {
      const [detection] = await call<Detection[]>("detect_agents", {
        agents: [
          instanceAgent(agent, useHub.getState().providerInstances, choice.providerInstanceId),
        ],
      });
      if (request.current === current && detection)
        setAccountChecks((checks) => ({ ...checks, [accountKey]: detection }));
    }
  };
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await loadOnboardingProgress();
        await refreshAgentDetections();
        if (!active) return;
        const local = localLaunchState(useHub.getState());
        const saved = useOnboarding.getState().progress.selection;
        const recommended = recommendedLaunchSelection(
          local,
          Object.fromEntries(local.agents.map((item) => [item.id, agentSelection(item.id)])),
          lastAgentSelection(),
        );
        setChoice(
          (saved && local.agents.some((item) => item.id === saved.agentId) ? saved : undefined) ||
            recommended || {
              agentId:
                local.agents.find((item) => item.id === "claude")?.id || local.agents[0]?.id || "",
              profileId: "",
            },
        );
        if (!useOnboarding.getState().error && !useOnboarding.getState().progress.startedAt)
          await saveOnboardingProgress({ startedAt: Date.now() });
      } catch (error) {
        if (active) setError(errorText(error));
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
      request.current++;
    };
  }, []);
  const change = (next: LaunchSelection) => {
    request.current++;
    setChoice(next);
    setError("");
    if (loaded && !useOnboarding.getState().error)
      void saveOnboardingProgress({ selection: next }).catch((error) => setError(errorText(error)));
  };
  const rememberAccountDetection = useCallback((checkedAgent: Agent, detection: Detection) => {
    const key = agentDetectionKey(checkedAgent);
    setAccountChecks((checks) => ({ ...checks, [key]: detection }));
  }, []);
  const closePanel = () => setPanel(undefined);
  const openAccount = () => {
    if (agent) setAccount({ agent, choice });
  };
  const openModel = (selection: LaunchSelection) => {
    const profile = s.profiles.find((item) => item.id === selection.profileId) || {
      id: uid(),
      name: "",
      protocol: "auto",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      hasKey: false,
    };
    setModel({ profile, choice: selection });
  };
  const openInstaller = (agentId?: string) => {
    setInstallAgentId(agentId);
    setPanel("install");
  };
  const closeConnectionPanel = () => {
    closePanel();
    setAccountChecks({});
    act(refresh);
  };
  const skip = () =>
    act(async () => {
      try {
        await saveOnboardingProgress({
          startedAt: progress.startedAt || Date.now(),
          dismissed: true,
        });
      } catch (error) {
        useHub
          .getState()
          .notify(
            translate(
              "暂时无法保存引导进度：{0}",
              "Could not save setup progress: {0}",
              errorText(error),
            ),
          );
      } finally {
        onClose();
      }
    });
  const proceed = () =>
    act(async () => {
      if (!canStartLaunch(status)) {
        if (status.state === "login" && !supportsInstances(agent)) {
          throw Error(
            translate(
              "{0} 完成官方登录后，点击「重新检测连接」。",
              "After signing in to {0}, select Check connection again.",
              status.reason,
            ),
          );
        }
        if (
          choice.providerInstanceId &&
          !s.providerInstances?.some(
            (item) => item.id === choice.providerInstanceId && item.agentId === choice.agentId,
          ) &&
          supportsInstances(agent)
        ) {
          openAccount();
          return;
        }
        if (apiNeedsAgent) openInstaller(local.agents.find((item) => item.id === "claude")?.id);
        else if (status.state === "install" || status.state === "unavailable")
          openInstaller(choice.agentId);
        else if (status.state === "login" && supportsInstances(agent)) openAccount();
        return;
      }
      await saveOnboardingProgress({
        startedAt: progress.startedAt || Date.now(),
        step: "task",
        dismissed: false,
        selection: choice,
      });
      rememberAgentSelection(choice);
      const session = useHub.getState().newSession("single", "", { selection: choice });
      if (!session)
        throw Error(translate("无法创建会话，请重试。", "Could not create a session. Try again."));
      await useHub.getState().save();
      onClose();
    });
  if (panel === "tour") return <FeatureTour onClose={closePanel} />;
  if (panel === "import")
    return <SetupImport agentId={choice.agentId} onClose={closePanel} onOpenSession={onClose} />;
  if (panel === "install")
    return <CliManager initialAgent={installAgentId} onClose={closeConnectionPanel} />;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy && !account && !model) skip();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="onboarding-shade" />
        <Dialog.Content
          ref={dialog}
          className={`setup-guide${desktop && /Mac/.test(navigator.platform) ? " native-mac" : ""}`}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialog.current?.focus();
          }}
        >
          <header className="setup-header onboarding-header" data-tauri-drag-region>
            <span className="onboarding-brand">
              <Sparkles size={19} /> Lumo
            </span>
            <Button className="text-button" disabled={busy} onClick={skip}>
              {translate("暂时跳过", "Skip for now")}
            </Button>
          </header>
          <main className="setup-body">
            <div className="setup-introduction">
              <div className="setup-companion">
                <img src="/mascot/lumo.png" alt="" width="200" height="200" />
              </div>
              <Dialog.Title>{translate("开始使用 Lumo", "Get started with Lumo")}</Dialog.Title>
              <div className="setup-entry-list">
                <Button
                  className="secondary setup-entry"
                  aria-labelledby="setup-tour-title"
                  disabled={busy}
                  onClick={() => setPanel("tour")}
                >
                  <BookOpen size={20} aria-hidden="true" />
                  <span>
                    <strong id="setup-tour-title">
                      {translate("了解 Lumo 的功能", "Explore Lumo")}
                    </strong>
                  </span>
                  <ArrowRight size={18} aria-hidden="true" />
                </Button>
                <Button
                  className="secondary setup-entry"
                  aria-labelledby="setup-import-title"
                  aria-describedby="setup-import-description"
                  disabled={busy}
                  onClick={() => setPanel("import")}
                >
                  <Download size={20} aria-hidden="true" />
                  <span>
                    <strong id="setup-import-title">
                      {translate("从其他 Agent 导入", "Import from another agent")}
                    </strong>
                    <small id="setup-import-description">
                      {translate(
                        "MCP · Skills · 规则 · 历史会话",
                        "MCP · Skills · Rules · Session history",
                      )}
                    </small>
                  </span>
                  <ArrowRight size={18} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <section
              className="setup-panel"
              aria-label={translate("连接 Agent", "Connect an agent")}
            >
              <div className="setup-panel-header">
                <h2>{translate("连接 Agent", "Connect an agent")}</h2>
                <Button
                  className="icon-button"
                  disabled={busy}
                  onClick={() => act(refresh)}
                  aria-label={translate("重新检测连接", "Check connection again")}
                  title={translate("重新检测连接", "Check connection again")}
                >
                  <RefreshCw size={15} className={busy ? "spin" : ""} />
                </Button>
              </div>
              {!loaded || (busy && !choice.agentId) ? (
                <p role="status">
                  {translate(
                    "正在检测这台电脑上的工具与配置……",
                    "Checking tools and settings on this computer…",
                  )}
                </p>
              ) : (
                <SetupConnection
                  agent={agent}
                  choice={choice}
                  onChange={change}
                  detected={detected}
                  status={status}
                  busy={busy}
                  onAccount={openAccount}
                  onModel={openModel}
                />
              )}
              {(error || storageError) && (
                <p className="setup-error" role="alert">
                  {error || storageError}
                </p>
              )}
              {storageError && (
                <Button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      saveOnboardingProgress({
                        step: "connect",
                        startedAt: Date.now(),
                        dismissed: false,
                        sampleSessionId: undefined,
                        sampleRunId: undefined,
                        samplePath: undefined,
                        sampleCompletedAt: undefined,
                        artifactOpenedAt: undefined,
                      }),
                    )
                  }
                >
                  {translate("重新开始设置", "Restart setup")}
                </Button>
              )}
              <Button
                className="primary setup-primary"
                disabled={
                  busy || !loaded || !!storageError || (apiNeedsConfiguration && !apiNeedsAgent)
                }
                loading={busy}
                onClick={proceed}
              >
                {canStartLaunch(status)
                  ? translate("进入工作台", "Open workspace")
                  : status.state === "install" || apiNeedsAgent
                    ? translate("安装并连接", "Install and connect")
                    : status.state === "login"
                      ? translate("连接账号", "Connect account")
                      : translate("完成连接配置", "Finish connection setup")}
                <ArrowRight size={16} />
              </Button>
            </section>
          </main>
        </Dialog.Content>
      </Dialog.Portal>
      {account && (
        <ProviderAccounts
          agent={account.agent}
          initialInstanceId={account.choice.providerInstanceId ?? ""}
          accountDetections={accountChecks}
          onAccountDetection={rememberAccountDetection}
          onSelect={(providerInstanceId) => {
            if (providerInstanceId !== account.choice.providerInstanceId)
              change({ ...account.choice, providerInstanceId, nativeModel: undefined });
            setAccount(undefined);
          }}
          onClose={() => setAccount(undefined)}
          className="setup-modal"
          overlayClassName="setup-modal-shade"
        />
      )}
      {model && (
        <ModelProfileForm
          profile={model.profile}
          onSaved={(profileId) => change({ ...model.choice, profileId })}
          onClose={() => setModel(undefined)}
          className="setup-modal"
          overlayClassName="setup-modal-shade"
        />
      )}
    </Dialog.Root>
  );
}
