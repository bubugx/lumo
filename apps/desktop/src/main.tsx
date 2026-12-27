import { Button as UiButton } from "@lumo/ui";
import { configureUiLocale } from "@lumo/ui/locale";
import { createRoot } from "react-dom/client";
import { startupPhase } from "./lib/startup";
import "./styles.less";
import "./pet.less";
import "./theme.less";
import "./onboarding.less";
import "./quick-starts.less";
import "./motion.less";
import { initDiagnostics } from "./lib/diagnostics";
import { initializeTheme } from "./lib/theme";
import { getLocale, initializeLocale, subscribeLocale, t, useLocale } from "./lib/i18n";
import { prepareOnboarding } from "./lib/onboarding";

// In the browser preview, let application menus handle the event before cancelling the default.
window.addEventListener("contextmenu", (event) => event.preventDefault());

const view = new URLSearchParams(location.search);
if (view.has("pet")) {
  document.documentElement.classList.add("pet-root");
} else if (view.has("skydive")) {
  document.documentElement.classList.add("skydive-root");
}
initializeTheme();
configureUiLocale({ getLocale, subscribe: subscribeLocale });
initDiagnostics();
startupPhase("entry");
const root = createRoot(document.getElementById("root")!);
function LocalizedWindow({ View }: { View: React.ComponentType }) {
  useLocale();
  return <View />;
}

function updateStartupLanguage() {
  document.title = t("Lumo · 和你的 Agent 团队一起创造", "Lumo · Build with your team of agents");
  const startup = document.querySelector("#root > .startup-screen");
  startup?.setAttribute("aria-label", t("正在启动 Lumo", "Starting Lumo"));
  const message = startup?.querySelector("p");
  if (message) message.textContent = t("正在准备你的工作空间…", "Preparing your workspace…");
}

async function start() {
  try {
    if (view.has("pet")) {
      const { Pet } = await import("./components/Pet");
      root.render(<LocalizedWindow View={Pet} />);
      return;
    }
    if (view.has("skydive")) {
      const { SkydiveWindow } = await import("./components/SkydiveWindow");
      root.render(<LocalizedWindow View={SkydiveWindow} />);
      return;
    }
    const startMs = performance.now();
    const [module, onboarding] = await Promise.all([
      import("./App").then((module) => {
        startupPhase("app_import", startMs);
        return module;
      }),
      prepareOnboarding()
        .catch(() => false)
        .then((value) => {
          startupPhase("onboarding", startMs);
          return value;
        }),
    ]);
    const App = module.App;
    startupPhase("render_requested");
    root.render(<App initialOnboarding={onboarding} />);
  } catch (error) {
    root.render(
      <main role="alert" style={{ padding: 40 }}>
        <h2>{t("暂时无法启动 Lumo", "Could not start Lumo")}</h2>
        <p>{String(error)}</p>
        <UiButton onClick={() => void start()}>{t("重试", "Retry")}</UiButton>
      </main>,
    );
  }
}
subscribeLocale(updateStartupLanguage);
updateStartupLanguage();
void initializeLocale().then(start);

import "@lumo/ui/style.less";
