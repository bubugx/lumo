import { t as translate } from "../lib/i18n";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@lumo/ui";
import { createResourceScopeLookup, type ResourceScope } from "../lib/resource-scope";
import { projectResourcePaths } from "../lib/projects";
import { useHub } from "../lib/store";
import type { Resource } from "../lib/types";
import { Select } from "./Select";

const unassignedProject = "__unassigned__";
export const scopeLabel = (scope: ResourceScope, label: string) =>
  scope.kind === "global"
    ? translate("全局{0}", "Global {0}", label)
    : scope.workspace
      ? translate("项目{0} · {1}", "Projects {0} · {1}", label, scope.workspace.name)
      : translate("未关联项目", "Archived Sessions");

/** Keep a management selection independent of the conversation's active project. */
export function useResourceScope(kind: Resource["kind"]) {
  const hub = useHub(
    useShallow((state) => ({
      resources: state.resources,
      workspaces: state.workspaces,
      libraryRoot: state.libraryRoot,
      activeWorkspace: state.activeWorkspace,
      scan: state.scan,
    })),
  );
  const [view, setView] = useState<"global" | "project">("global");
  const [projectId, setProjectId] = useState(hub.activeWorkspace);
  const [scanning, setScanning] = useState(false);
  const resourceScope = useMemo(
    () => createResourceScopeLookup(hub.libraryRoot, hub.workspaces),
    [hub.libraryRoot, hub.workspaces],
  );
  const entries = useMemo(
    () =>
      hub.resources
        .filter((resource) => resource.kind === kind)
        .map((resource) => ({
          resource,
          scope: resourceScope(resource),
        })),
    [hub.resources, resourceScope, kind],
  );
  const unassigned = entries.some(({ scope }) => scope.kind === "unassigned");
  const selectedProject =
    projectId === unassignedProject && unassigned
      ? unassignedProject
      : (hub.workspaces.find((workspace) => workspace.id === projectId)?.id ??
        hub.workspaces[0]?.id ??
        (unassigned ? unassignedProject : ""));
  const workspace = hub.workspaces.find((item) => item.id === selectedProject);
  const scope: ResourceScope =
    view === "global"
      ? { kind: "global", root: hub.libraryRoot, relativePath: "" }
      : workspace
        ? {
            kind: "project",
            root: workspace.homePath || workspace.path,
            workspace,
            relativePath: "",
          }
        : { kind: "unassigned", relativePath: "" };
  const cwd = scope.root;
  useEffect(() => {
    if (view === "project" && !cwd) {
      setScanning(false);
      return;
    }
    let current = true;
    setScanning(true);
    void hub
      .scan(view === "project" && workspace ? projectResourcePaths(workspace) : cwd || undefined)
      .finally(() => {
        if (current) setScanning(false);
      });
    return () => {
      current = false;
    };
  }, [view, cwd, workspace?.revision, hub.scan]);
  return {
    view,
    setView,
    projectId: selectedProject,
    setProjectId,
    workspaces: hub.workspaces,
    workspace,
    unassigned,
    scope,
    scanning,
    canCreate: view === "global" || !!workspace,
    entries,
    resourceScope,
    visible: entries.filter(({ scope }) =>
      view === "global"
        ? scope.kind === "global"
        : selectedProject === unassignedProject
          ? scope.kind === "unassigned"
          : scope.kind === "project" && scope.workspace?.id === selectedProject,
    ),
    selectResource(resource: Resource) {
      const scope = resourceScope(resource);
      setView(scope.kind === "global" ? "global" : "project");
      if (scope.kind !== "global") setProjectId(scope.workspace?.id ?? unassignedProject);
      return scope;
    },
  };
}

export function ResourceScopeControls({
  state,
  label,
  onChange,
  panelIntro,
  children,
}: {
  state: ReturnType<typeof useResourceScope>;
  label: string;
  onChange: () => void;
  panelIntro?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const selectView = (view: "global" | "project") => {
    state.setView(view);
    onChange();
  };
  return (
    <>
      <div
        className="plugin-view-tabs rule-scope-tabs"
        role="tablist"
        aria-label={translate("{0}范围", "{0} Scope", label)}
      >
        {(["global", "project"] as const).map((view) => (
          <Button
            key={view}
            id={`${id}-${view}`}
            role="tab"
            aria-selected={state.view === view}
            aria-controls={`${id}-panel`}
            tabIndex={state.view === view ? 0 : -1}
            onClick={() => selectView(view)}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "global"
                  : event.key === "End"
                    ? "project"
                    : view === "global"
                      ? "project"
                      : "global";
              selectView(next);
              document.getElementById(`${id}-${next}`)?.focus();
            }}
          >
            {view === "global"
              ? translate("全局{0}", "Global {0}", label)
              : translate("项目{0}", "Item {0}", label)}
          </Button>
        ))}
      </div>
      <section
        id={`${id}-panel`}
        className={`resource-scope-panel ${state.view}`}
        role="tabpanel"
        aria-labelledby={`${id}-${state.view}`}
        aria-busy={state.scanning}
        tabIndex={0}
      >
        {panelIntro}
        {state.view === "project" && (
          <div className="rule-project-scope">
            {!!state.projectId && (
              <Select
                label={translate("所属项目", "Items to which")}
                value={state.projectId}
                onValueChange={(value) => {
                  state.setProjectId(value);
                  onChange();
                }}
                options={[
                  ...state.workspaces.map((workspace) => ({
                    value: workspace.id,
                    label: workspace.name,
                    description: workspace.path,
                  })),
                  ...(state.unassigned
                    ? [
                        {
                          value: unassignedProject,
                          label: translate("未关联项目", "Archived Sessions"),
                          description: translate(
                            "目录尚未添加为项目",
                            "ResourceScopeControls Project directory not added yet.",
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </div>
        )}
        {children}
      </section>
    </>
  );
}

export function ResourceScopeInfo({ scope, label }: { scope: ResourceScope; label: string }) {
  return (
    <div className="rule-form-scope">
      <strong>{scopeLabel(scope, label)}</strong>
      <span>{scope.root || translate("适用于所有会话", "ResourceScopeControls Applies to all sessions.")}</span>
    </div>
  );
}
