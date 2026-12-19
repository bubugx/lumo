import { useHub } from "./store";
import { leaveComputerSession } from "./computer-workspace";

export function openLumo() {
  leaveComputerSession();
  const hub = useHub.getState();
  const session = hub.sessions.find((item) => item.kind === "lumo");
  if (!session) {
    hub.newSession("single", "", { kind: "lumo" });
    return;
  }
  hub.update({
    sessions: session.archivedAt
      ? hub.sessions.map((item) =>
          item.id === session.id ? { ...item, archivedAt: undefined } : item,
        )
      : hub.sessions,
    activeSession: session.id,
    activeWorkspace: "",
    page: "workbench",
  });
}
