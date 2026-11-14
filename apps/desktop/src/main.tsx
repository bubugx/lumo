import { Button as UiButton } from "@lumo/ui";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./pet.css";
import "./theme.css";
import "./onboarding.css";
import "./quick-starts.css";
import { initDiagnostics } from "./lib/diagnostics";
import { initializeTheme } from "./lib/theme";
import { prepareOnboarding } from "./lib/onboarding";
if (new URLSearchParams(location.search).has("pet")) {
  document.documentElement.classList.add("pet-root");
}
initializeTheme();
initDiagnostics();
const root = createRoot(document.getElementById("root")!);
async function start() {
  try {
    const onboarding = new URLSearchParams(location.search).has("pet")
      ? false
      : await prepareOnboarding();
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

import "@lumo/ui/style.css";
