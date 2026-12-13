import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../apps/desktop/src/App";
import { useHub } from "../../apps/desktop/src/lib/store";
import { initializeTheme } from "../../apps/desktop/src/lib/theme";
import "../../apps/desktop/src/styles.css";
import "../../apps/desktop/src/theme.css";
import "../../apps/desktop/src/pet.css";
import "../../apps/desktop/src/onboarding.css";
import "../../apps/desktop/src/quick-starts.css";
const config = __QA_CONFIG__;
const wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  state = () => useHub.getState(),
  chat = () => state().sessions.find((s) => s.id === "visual");
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const until = async (test, label) => {
  for (let i = 0; i < 2000; i++) {
    if (await test()) return;
    await wait(40);
  }
  throw Error(label + " / " + state().notice);
};
const report = (data) =>
  fetch(config.endpoint + "/result", { method: "POST", body: JSON.stringify(data) });
(async () => {
  try {
    localStorage.setItem("lumo.telemetry", "false");
    initializeTheme();
    useHub.setState({
      detect: async () =>
        useHub.setState({ detections: [{ id: "codex", installed: true }], detecting: false }),
      scan: async () => {},
    });
    state().update({
      agents: [config.agent],
      detections: [{ id: "codex", installed: true }],
      roles: [
        ["总调度", "统筹任务和交付"],
        ["视觉设计师", "设计创作、令牌与真实画面验收"],
        ["工程师", "消费设计基线实现界面"],
        ["质量复核员", "独立验证最终产物"],
      ].map(([name, identity], i) => ({
        id: "role" + i,
        name,
        identity,
        agentId: "codex",
        profileId: "",
        color: "#7f9d8f",
      })),
      resources: [],
      profiles: [],
      plugins: [],
      workspaces: [{ id: "project", name: "隔离视觉案例", path: config.project }],
      sessions: [
        {
          id: "visual",
          name: "视觉基线到实现验收",
          workspaceId: "project",
          agentId: "codex",
          profileId: "",
          mode: "single",
          roleIds: [],
          nativeIds: {},
          messages: [],
          status: "idle",
          permissionMode: "full",
          created: Date.now(),
        },
      ],
      activeSession: "visual",
      activeWorkspace: "project",
      petEnabled: false,
      activityFloatEnabled: false,
      sidebarCollapsed: true,
      tool: null,
      hostEventCursor: 0,
    });
    await state().save();
    createRoot(document.getElementById("root")).render(<App initialOnboarding={false} />);
    await until(() => state().ready, "native init");
    await state().send(
      "@team CASE:visual 请设计并实现一个产品工作台，保留设计基线，经实际页面视觉验收后交付。",
    );
    await until(() => chat().teamRun?.status === "complete", "design-to-UI visual loop");
    const run = chat().teamRun;
    check(run.selectionMode === "auto", "not automatic roster");
    for (const stage of ["visual_design", "ui_implementation", "visual_review"])
      check(
        run.tasks.some((t) => t.stage === stage && t.status === "completed"),
        "missing completed stage " + stage,
      );
    const design = run.tasks.find((t) => t.id === "design"),
      ui = run.tasks.find((t) => t.id === "ui"),
      visual = run.tasks.find((t) => t.id === "visual");
    check(
      ui.contextSources.some(
        (id) => design.contextSources.indexOf(id) < 0 && id.startsWith("outcome:"),
      ),
      "UI design provenance not recorded",
    );
    check(
      ui.handoffFrom.includes("design") && visual.handoffFrom.includes("design"),
      "transitive design handoff missing from visualization",
    );
    check(
      visual.roleId !== ui.roleId && visual.roleId === design.roleId,
      "designer does not verify real implementation independently of engineer",
    );
    check(
      run.review?.verdict === "pass" && run.governance.finalArtifacts.includes("visual-index.html"),
      "missing final verified deliverable",
    );
    await report({
      passed: true,
      engine:
        "actual Tauri/WebKit App/store + native DAG + deterministic stdio role processes + actual Chrome page validation",
      automaticRoster: true,
      stages: run.tasks
        .filter((t) => t.phase === "work")
        .map((t) => ({
          id: t.id,
          stage: t.stage,
          roleId: t.roleId,
          status: t.status,
          contextSources: t.contextSources,
          handoffFrom: t.handoffFrom,
        })),
      independentVisualReview: true,
      snapshotReview: true,
      actualDelivery: true,
    });
  } catch (error) {
    await report({
      passed: false,
      error: String(error),
      detail: chat()?.teamRun?.detail,
      tasks: chat()?.teamRun?.tasks?.map((t) => ({ id: t.id, status: t.status, stage: t.stage })),
    });
  }
})();
