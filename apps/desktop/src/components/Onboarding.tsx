import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@lumo/ui";
import { ArrowRight, BookOpen, Download, Sparkles } from "lucide-react";
import { useHub, refreshAgentDetections } from "../lib/store";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { agentSelection, lastAgentSelection, rememberAgentSelection } from "../lib/agent-selection";
import { agentDetectionKey } from "../lib/agent-detection";
import { instanceAgent, supportsInstances } from "../lib/provider-instances";
import {
  canStartLaunch,
  inspectLaunchSelection,
  recommendedLaunchSelection,
  type LaunchSelection,
} from "../lib/launch-selection";
import { loadOnboardingProgress, saveOnboardingProgress, useOnboarding } from "../lib/onboarding";
import { defaultA2aConnection } from "../lib/a2a";
import type { Agent, Detection, Profile } from "../lib/types";
import { CliManager } from "./CliManager";
import { ProviderAccounts } from "./ProviderAccounts";
import { ModelProfileForm } from "./ModelProfileForm";
import { A2aAgents } from "./A2aAgents";
import { FeatureTour } from "./FeatureTour";
import { SetupConnection } from "./SetupConnection";
import { SetupImport } from "./SetupImport";
import "../setup-guide.less";

export function Onboarding({ onClose }: { onClose: () => void }) {
  const s = useHub();
  const { progress, loaded, error: storageError } = useOnboarding();
  const [choice, setChoice] = useState<LaunchSelection>({ agentId: "", profileId: "" });
  const [panel, setPanel] = useState<"install" | "account" | "model" | "tour" | "a2a" | "import">();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [accountCheck, setAccountCheck] = useState<{ key: string; detection: Detection }>();
  const [a2a, setA2a] = useState<Agent>();
  const dialog = useRef<HTMLDivElement>(null);
  const acting = useRef(false);
  const request = useRef(0);
  const agent = s.agents.find((item) => item.id === choice.agentId);
  let accountKey = "";
  try {
    if (agent)
      accountKey = agentDetectionKey(
        instanceAgent(agent, s.providerInstances, choice.providerInstanceId),
      );
  } catch {
    /* The connection view explains a removed account. */
  }
  const accountDetection = accountCheck?.key === accountKey ? accountCheck.detection : undefined;
  const status = inspectLaunchSelection(s, choice, accountDetection);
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
      if (request.current === current && detection) setAccountCheck({ key: accountKey, detection });
    }
  };
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await loadOnboardingProgress();
        await refreshAgentDetections();
        if (!active) return;
        const hub = useHub.getState();
        const saved = useOnboarding.getState().progress.selection;
        const recommended = recommendedLaunchSelection(
          hub,
          Object.fromEntries(hub.agents.map((item) => [item.id, agentSelection(item.id)])),
          lastAgentSelection(),
        );
        setChoice(
          saved ||
            recommended || {
              agentId:
                hub.agents.find((item) => item.id === "claude")?.id || hub.agents[0]?.id || "",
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
  const closePanel = () => setPanel(undefined);
  const closeConnectionPanel = () => {
    closePanel();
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
        useHub.getState().notify(`暂时无法保存引导进度：${errorText(error)}`);
      } finally {
        onClose();
      }
    });
  const proceed = () =>
    act(async () => {
      if (!canStartLaunch(status)) {
        if (agent?.protocol === "a2a") {
          setA2a(agent);
          setPanel("a2a");
          return;
        }
        if (status.state === "login" && !supportsInstances(agent)) {
          throw Error(`${status.reason} 完成官方登录后，点击「重新检测连接」。`);
        }
        if (
          choice.providerInstanceId &&
          !s.providerInstances?.some(
            (item) => item.id === choice.providerInstanceId && item.agentId === choice.agentId,
          ) &&
          supportsInstances(agent)
        ) {
          setPanel("account");
          return;
        }
        setPanel(
          status.state === "install" || status.state === "unavailable"
            ? "install"
            : status.state === "login" && supportsInstances(agent)
              ? "account"
              : "model",
        );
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
      if (!session) throw Error("无法创建会话，请重试。");
      await useHub.getState().save();
      onClose();
    });
  if (panel === "tour") return <FeatureTour onClose={closePanel} />;
  if (panel === "import")
    return <SetupImport agentId={choice.agentId} onClose={closePanel} onOpenSession={onClose} />;
  if (panel === "install")
    return <CliManager initialAgentId={choice.agentId} onClose={closeConnectionPanel} />;
  if (panel === "account" && agent)
    return (
      <ProviderAccounts
        agent={agent}
        initialInstanceId={choice.providerInstanceId}
        onSelect={(providerInstanceId) => {
          change({ ...choice, providerInstanceId, nativeModel: undefined });
          setPanel(undefined);
          setAccountCheck(undefined);
        }}
        onClose={closeConnectionPanel}
      />
    );
  if (panel === "model") {
    const profile: Profile = s.profiles.find((item) => item.id === choice.profileId) || {
      id: uid(),
      name: "",
      protocol: "auto",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      hasKey: false,
    };
    return (
      <ModelProfileForm
        profile={profile}
        onSaved={(profileId) => change({ ...choice, profileId })}
        onClose={closePanel}
      />
    );
  }
  if (panel === "a2a")
    return (
      <A2aAgents
        editing={a2a}
        onEdit={(value) => {
          if (value) setA2a(value);
          else {
            if (a2a && useHub.getState().agents.some((item) => item.id === a2a.id))
              change({ agentId: a2a.id, profileId: "" });
            closeConnectionPanel();
          }
        }}
      />
    );
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) skip();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="onboarding-shade" />
        <Dialog.Content
          ref={dialog}
          className={`setup-guide${desktop && /Mac/.test(navigator.platform) ? " native-mac" : ""}`}
          aria-describedby="setup-description"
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
              暂时跳过
            </Button>
          </header>
          <main className="setup-body">
            <div className="setup-introduction">
              <div className="setup-companion">
                <img src="/mascot/lumo.png" alt="" width="200" height="200" />
              </div>
              <p className="setup-eyebrow">从一个 Agent 开始</p>
              <Dialog.Title>开始你的第一项工作</Dialog.Title>
              <Dialog.Description id="setup-description">
                连接已有的 Agent 或模型，在同一个工作台查看执行过程与成果。
              </Dialog.Description>
              <div className="setup-entry-list">
                <Button
                  className="secondary setup-entry"
                  aria-labelledby="setup-tour-title"
                  aria-describedby="setup-tour-description"
                  disabled={busy}
                  onClick={() => setPanel("tour")}
                >
                  <BookOpen size={20} aria-hidden="true" />
                  <span>
                    <strong id="setup-tour-title">了解 Lumo 的功能</strong>
                    <small id="setup-tour-description">工作台 · 角色协作 · 自动化</small>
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
                    <strong id="setup-import-title">从其他 Agent 导入</strong>
                    <small id="setup-import-description">MCP · Skills · 规则 · 历史会话</small>
                  </span>
                  <ArrowRight size={18} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <section className="setup-panel" aria-label="连接 Agent">
              <h2>连接你的 Agent</h2>
              {!loaded || (busy && !choice.agentId) ? (
                <p role="status">正在检测这台电脑上的工具与配置……</p>
              ) : (
                <SetupConnection
                  choice={choice}
                  onChange={change}
                  accountDetection={accountDetection}
                  busy={busy}
                  onRefresh={() => act(refresh)}
                  onInstall={() => setPanel("install")}
                  onAccount={() => setPanel("account")}
                  onModel={() => setPanel("model")}
                  onA2a={() => {
                    setA2a({
                      id: uid(),
                      name: "",
                      command: "",
                      args: [],
                      env: {},
                      protocol: "a2a",
                      a2a: defaultA2aConnection,
                      description: "",
                      color: "var(--lumo-brand)",
                    });
                    setPanel("a2a");
                  }}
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
                  重新开始设置
                </Button>
              )}
              <Button
                className="primary setup-primary"
                disabled={busy || !loaded || !choice.agentId || !!storageError}
                loading={busy}
                onClick={proceed}
              >
                {canStartLaunch(status)
                  ? "进入工作台"
                  : status.state === "install"
                    ? "安装并连接"
                    : status.state === "login"
                      ? "连接账号"
                      : "完成连接配置"}
                <ArrowRight size={16} />
              </Button>
              <p className="setup-hint">模型费用遵循所选供应商。检测不会自动发起模型任务。</p>
            </section>
          </main>
          <footer className="setup-footer">
            连接 Agent<span>→</span>开始任务<span>→</span>查看成果
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
