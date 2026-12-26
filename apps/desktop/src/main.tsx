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

// In the browser preview, let application menus handle the event before cancelling the default.
window.addEventListener("contextmenu", (event) => event.preventDefault());

const view = new URLSearchParams(location.search);
if (view.has("pet")) {
  document.documentElement.classList.add("pet-root");
} else if (view.has("skydive")) {
  document.documentElement.classList.add("skydive-root");
}
initializeTheme();
initDiagnostics();
startupPhase("entry");
const root = createRoot(document.getElementById("root")!);
async function start() {
  try {
    if (view.has("pet")) {
      const { Pet } = await import("./components/Pet");
      root.render(<Pet />);
      return;
    }
    if (view.has("skydive")) {
      const { SkydiveWindow } = await import("./components/SkydiveWindow");
      root.render(<SkydiveWindow />);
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
        <h2>暂时无法启动 Lumo</h2>
        <p>{String(error)}</p>
        <UiButton onClick={() => void start()}>重试</UiButton>
      </main>,
    );
  }
}
void start();

import "@lumo/ui/style.less";
