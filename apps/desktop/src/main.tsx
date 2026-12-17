import { Button as UiButton } from "@lumo/ui";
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
import { prepareOnboarding } from "./lib/onboarding";
if (new URLSearchParams(location.search).has("voice"))
  document.documentElement.classList.add("voice-root");
if (new URLSearchParams(location.search).has("pet")) {
  document.documentElement.classList.add("pet-root");
}
initializeTheme();
initDiagnostics();
startupPhase("entry");
const root = createRoot(document.getElementById("root")!);
async function start() {
  try {
    if (new URLSearchParams(location.search).has("voice")) {
      const { VoiceOverlay } = await import("./components/VoiceInput");
      root.render(<VoiceOverlay />);
      return;
    }
    const startMs = performance.now();
    const [module, onboarding] = await Promise.all([
      import("./App").then((module) => {
        startupPhase("app_import", startMs);
        return module;
      }),
      (new URLSearchParams(location.search).has("pet")
        ? Promise.resolve(false)
        : prepareOnboarding()
      ).then((value) => {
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
        <h2>暂时无法启动 Lumo</h2>
        <p>{String(error)}</p>
        <UiButton onClick={() => void start()}>重试</UiButton>
      </main>,
    );
  }
}
void start();

import "@lumo/ui/style.less";
