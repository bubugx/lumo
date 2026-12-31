// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RoleRecords } from "../src/components/RoleRecords";
import { useComputerWorkspace } from "../src/lib/computer-workspace";
import { useMessageFocus } from "../src/lib/message-focus";
import { useHub } from "../src/lib/store";
import type { Role, Session } from "../src/lib/types";

it("opens the original message from a role's historical team execution", async () => {
  const role: Role = {
    id: "reviewer",
    name: "审阅者",
    agentId: "codex",
    profileId: "",
    identity: "代码审阅",
    color: "#627080",
  };
  const session: Session = {
    id: "project-chat",
    workspaceId: "project-b",
    name: "项目会话",
    agentId: role.agentId,
    profileId: "",
    mode: "team",
    roleIds: [role.id],
    status: "completed",
    messages: [
      {
        id: "old-assistant-turn",
        role: "assistant",
        roleId: role.id,
        name: role.name,
        teamRunId: "old-run",
        teamTaskId: "task",
        teamTaskTitle: "上次回归验收",
        status: "completed",
        blocks: [],
        time: 1,
      },
    ],
    teamRun: {
      id: "current-run",
      userMessageId: "current-user-turn",
      coordinatorId: role.id,
      status: "active",
      tasks: [],
    },
    collaborationView: "summary",
    created: 0,
    nativeIds: {},
  };
  const previousHub = useHub.getState();
  const previousFocus = useMessageFocus.getState();
  const previousComputer = useComputerWorkspace.getState();
  const scan = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useHub.setState({
    page: "settings",
    activeSession: "other-chat",
    activeWorkspace: "",
    workspaces: [{ id: "project-b", name: "验收项目", path: "/workspace/project-b" }],
    roles: [role],
    sessions: [session],
    update: (patch) => useHub.setState(patch),
    notify,
    scan,
  });
  useComputerWorkspace.setState({
    active: { deviceId: "work-computer", sessionId: "remote-chat" },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(RoleRecords, { role, onClose() {}, onEdit() {} })),
    );
    const action = container.querySelector<HTMLButtonElement>(".role-work-row button");
    expect(action?.textContent).toBe("回到这次执行");
    await act(async () => action!.click());

    expect(useHub.getState()).toMatchObject({
      page: "workbench",
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
      sessions: [{ collaborationView: "full", teamRun: { id: "current-run" } }],
    });
    expect(useMessageFocus.getState()).toMatchObject({
      sessionId: session.id,
      messageId: "old-assistant-turn",
    });
    expect(useComputerWorkspace.getState().active).toBeUndefined();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    useHub.setState(previousHub, true);
    useMessageFocus.setState(previousFocus, true);
    useComputerWorkspace.setState(previousComputer, true);
    vi.unstubAllGlobals();
  }
});
