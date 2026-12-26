import { t as translate } from "../lib/i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Empty } from "@lumo/ui";
import { Download, FileText, Plus, Search } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { createResourceScopeLookup, type ResourceScope } from "../lib/resource-scope";
import type { Resource } from "../lib/types";
import type { SettingsTarget } from "../lib/settings-navigation";
import { ManagementSearch, matchesSearch } from "./ManagementSearch";
import { Modal } from "./Modal";
import { RefreshButton } from "./RefreshButton";
import { ResourceForm } from "./ResourceForm";
import { Select } from "./Select";

type RuleView = "global" | "project";
type RuleEntry = { resource: Resource; scope: ResourceScope };
const unassignedProject = "__unassigned__";
const scopeName = (scope: ResourceScope) =>
  scope.kind === "global"
    ? translate("全局规则", "Rule Management")
    : scope.workspace
      ? translate("项目规则 · {0}", "Project Rules · {0}", scope.workspace.name)
      : translate("未关联项目", "Archived Sessions");

export function RuleManagement({ target }: { target?: SettingsTarget }) {
  const s = useHub(
    useShallow((state) => ({
      resources: state.resources,
      libraryRoot: state.libraryRoot,
      workspaces: state.workspaces,
      activeWorkspace: state.activeWorkspace,
      scan: state.scan,
      notify: state.notify,
    })),
  );
  const [view, setView] = useState<RuleView>("global");
  const [projectId, setProjectId] = useState(s.activeWorkspace);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<{ scope: ResourceScope; resource?: Resource } | null>(null);
  const [removing, setRemoving] = useState<RuleEntry | null>(null);
  const [busy, setBusy] = useState("");
  const [scanning, setScanning] = useState(false);
  const handledTarget = useRef<SettingsTarget | undefined>(undefined);
  const tabsId = useId();
  const rules = useMemo(() => {
    const resourceScope = createResourceScopeLookup(s.libraryRoot, s.workspaces);
    return s.resources
      .filter((resource) => resource.kind === "rule")
      .map((resource) => ({
        resource,
        scope: resourceScope(resource),
      }));
  }, [s.resources, s.libraryRoot, s.workspaces]);
  const unassigned = rules.some(({ scope }) => scope.kind === "unassigned");
  const project = s.workspaces.find((workspace) => workspace.id === projectId);
  const selectedProject =
    projectId === unassignedProject && unassigned
      ? unassignedProject
      : (project?.id ?? s.workspaces[0]?.id ?? (unassigned ? unassignedProject : ""));
  const workspace = s.workspaces.find((item) => item.id === selectedProject);
  const cwd = view === "global" ? s.libraryRoot : workspace?.path;
  const scope: ResourceScope =
    view === "global"
      ? { kind: "global", root: s.libraryRoot, relativePath: "" }
      : workspace
        ? { kind: "project", root: workspace.path, workspace, relativePath: "" }
        : { kind: "unassigned", relativePath: "" };
  const canCreate = view === "global" || !!workspace;
  const visible = rules.filter(
    ({ resource, scope }) =>
      (view === "global"
        ? scope.kind === "global"
        : selectedProject === unassignedProject
          ? scope.kind === "unassigned"
          : scope.kind === "project" && scope.workspace?.id === selectedProject) &&
      matchesSearch(query, resource.name, resource.path, scope.workspace?.name),
  );

  useEffect(() => {
    if (!target?.itemId || handledTarget.current === target) return;
    const entry = rules.find(({ resource }) => resource.id === target.itemId);
    if (!entry) return;
    handledTarget.current = target;
    setView(entry.scope.kind === "global" ? "global" : "project");
    if (entry.scope.kind !== "global") setProjectId(entry.scope.workspace?.id ?? unassignedProject);
    setQuery("");
    setEditor(entry);
  }, [target, rules]);

  // Discover the selected project's files without changing the active workspace.
  useEffect(() => {
    if (view !== "global" && !cwd) {
      setScanning(false);
      return;
    }
    let current = true;
    setScanning(true);
    void s.scan(cwd || undefined).finally(() => {
      if (current) setScanning(false);
    });
    return () => {
      current = false;
    };
  }, [view, cwd, s.scan]);

  const save = async (name: string, content: string) => {
    if (!editor) return;
    const { resource, scope } = editor;
    if (resource) {
      if (!scope.root)
        throw Error(
          translate(
            "请先将规则所在目录添加为项目，再编辑规则",
            "Please add the directory of the rules to the item first and edit the rule",
          ),
        );
      await call("write_workspace_file", { cwd: scope.root, path: resource.path, content });
    } else {
      if (scope.kind === "project" && !scope.root)
        throw Error(translate("请选择所属项目", "Select project to belong to"));
      await call("create_resource", {
        kind: "rule",
        name,
        content,
        ...(scope.kind === "project" ? { cwd: scope.root } : {}),
      });
    }
    await s.scan(scope.root || undefined);
    setEditor(null);
  };

  const importFiles = async () => {
    if (busy || !canCreate) return;
    // Capture the destination before opening the system picker or awaiting IPC.
    const destination = scope;
    setBusy("import");
    const failures: string[] = [];
    let imported = 0;
    try {
      const selected = await open({
        title: translate("导入{0}", "Import {0}", scopeName(destination)),
        multiple: true,
        filters: [
          { name: translate("Markdown 文档", "Markdown document"), extensions: ["md", "txt"] },
        ],
      });
      const paths = selected ? (Array.isArray(selected) ? selected : [selected]) : [];
      for (const path of [...new Set(paths)]) {
        try {
          const resource = await call<Resource>("import_resource", {
            kind: "rule",
            path,
            ...(destination.kind === "project" ? { cwd: destination.root } : {}),
          });
          const latest = useHub.getState();
          latest.update({
            resources: [
              ...latest.resources.filter((item) => item.id !== resource.id),
              { ...resource, enabled: true },
            ],
          });
          imported++;
        } catch (error) {
          failures.push(`${path.split(/[\\/]/).pop()}：${errorText(error)}`);
        }
      }
      if (imported) {
        await s.scan(destination.root || undefined);
        await useHub.getState().save();
      }
      if (imported || failures.length)
        s.notify(
          [
            imported
              ? translate(
                  "已导入 {0} 项到{1}",
                  "Imported {0} entry to {1}",
                  imported,
                  scopeName(destination),
                )
              : "",
            ...failures,
          ]
            .filter(Boolean)
            .join("\n"),
        );
    } catch (error) {
      s.notify(errorText(error));
    } finally {
      setBusy("");
    }
  };

  const selectView = (value: RuleView) => {
    setView(value);
    setQuery("");
  };
  return (
    <>
      <div className="settings-heading">
        <div>
          <h1>{translate("规则", "Rules")}</h1>
          <p>
            {translate(
              "全局规则适用于所有会话，项目规则仅在关联项目中加载。",
              "Global rules apply to all sessions, project rules are only loaded in associated projects.",
            )}
          </p>
        </div>
        <RefreshButton
          className="secondary"
          title={translate("刷新规则", "Refresh Rules")}
          loading={scanning}
          disabled={view === "project" && !workspace}
          onRefresh={() => s.scan(cwd || undefined)}
        />
        <Button
          className="secondary"
          loading={busy === "import"}
          disabled={!!busy || scanning || !canCreate}
          onClick={() => void importFiles()}
        >
          <Download size={14} />
          {translate("导入", "Import")}
        </Button>
        <Button
          className="primary"
          disabled={scanning || !canCreate}
          onClick={() => setEditor({ scope })}
        >
          <Plus size={15} />
          {translate("添加", "Composer Controls")}
        </Button>
      </div>
      <div
        className="plugin-view-tabs rule-scope-tabs"
        role="tablist"
        aria-label={translate("规则范围", "Scope of the rules")}
      >
        {(["global", "project"] as const).map((value) => (
          <Button
            key={value}
            id={`${tabsId}-${value}`}
            role="tab"
            aria-selected={view === value}
            aria-controls={`${tabsId}-panel`}
            tabIndex={view === value ? 0 : -1}
            onClick={() => selectView(value)}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "global"
                  : event.key === "End"
                    ? "project"
                    : value === "global"
                      ? "project"
                      : "global";
              selectView(next);
              document.getElementById(`${tabsId}-${next}`)?.focus();
            }}
          >
            {value === "global"
              ? translate("全局规则", "Rule Management")
              : translate("项目规则", "Project rules")}
          </Button>
        ))}
      </div>
      <section
        id={`${tabsId}-panel`}
        className={`resource-scope-panel ${view}`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${view}`}
        aria-busy={scanning}
        tabIndex={0}
      >
        {view === "project" && (
          <div className="rule-project-scope">
            {!!selectedProject && (
              <Select
                label={translate("所属项目", "Items to which")}
                value={selectedProject}
                onValueChange={(id) => {
                  setProjectId(id);
                  setQuery("");
                }}
                options={[
                  ...s.workspaces.map((item) => ({
                    value: item.id,
                    label: item.name,
                    description: item.path,
                  })),
                  ...(unassigned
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
        <div className="management-toolbar">
          <ManagementSearch
            value={query}
            onChange={setQuery}
            label={
              view === "global"
                ? translate("搜索全局规则", "Search global rules")
                : translate("搜索项目规则", "Search project rules")
            }
          />
          <span className="management-result-count">
            {visible.length}
            {translate(" 项", " Items")}
          </span>
        </div>
        <div className="resource-list">
          {visible.map(({ resource, scope }) => (
            <section key={resource.id} className="resource-item">
              <article className="setting-row">
                <span className="management-resource-icon">
                  <FileText size={17} />
                </span>
                <div>
                  <strong title={resource.name}>{resource.name}</strong>
                  <p className="resource-origin" title={resource.path}>
                    {scopeName(scope)} · {scope.relativePath}
                  </p>
                </div>
                <Button
                  className={`toggle ${resource.enabled ? "on" : ""}`}
                  aria-label={`${resource.enabled ? translate("停用", "Disable") : translate("启用", "Enable")} ${resource.name}`}
                  aria-pressed={resource.enabled}
                  onClick={() => {
                    const latest = useHub.getState();
                    latest.update({
                      resources: latest.resources.map((item) =>
                        item.id === resource.id ? { ...item, enabled: !item.enabled } : item,
                      ),
                    });
                  }}
                >
                  <span />
                </Button>
                <Button
                  className="secondary"
                  aria-label={translate("编辑 {0}", "Edit {0}", resource.name)}
                  disabled={!scope.root}
                  onClick={() => setEditor({ resource, scope })}
                >
                  {translate("编辑", "Edit Knowledge Library")}
                </Button>
                <Button
                  className="secondary"
                  aria-label={translate("移除 {0}", "Remove {0}", resource.name)}
                  disabled={!!busy || !scope.root}
                  onClick={() => setRemoving({ resource, scope })}
                >
                  {translate("移除", "Remove")}
                </Button>
              </article>
            </section>
          ))}
        </div>
        {!visible.length && (
          <Empty
            image={query ? <Search /> : <FileText />}
            size="compact"
            title={
              scanning
                ? translate("正在读取规则…", "Reading rules…")
                : query
                  ? translate("没有匹配的规则", "No matching rules")
                  : view === "global"
                    ? translate("还没有全局规则", "No global rules")
                    : !selectedProject
                      ? translate("还没有项目", "There's no project.")
                      : translate("该项目还没有规则", "No rules for this project")
            }
          >
            {!scanning && (query || canCreate) && (
              <Button
                className="secondary"
                onClick={() => (query ? setQuery("") : setEditor({ scope }))}
              >
                {query
                  ? translate("清除搜索", "Management Search")
                  : view === "global"
                    ? translate("添加全局规则", "Add global rule")
                    : translate("添加项目规则", "Add project rule")}
              </Button>
            )}
          </Empty>
        )}
      </section>
      {editor && (
        <Modal
          title={`${editor.resource ? translate("编辑", "Edit Knowledge Library") : translate("添加", "Composer Controls")}${editor.scope.kind === "global" ? translate("全局规则", "Rule Management") : translate("项目规则", "Project rules")}`}
          onClose={() => setEditor(null)}
        >
          <ResourceForm
            kind="rule"
            resource={editor.resource}
            onSave={save}
            onCancel={() => setEditor(null)}
          >
            <div className="rule-form-scope">
              <strong>{scopeName(editor.scope)}</strong>
              <span>{editor.scope.root || translate("适用于所有会话", "ResourceScopeControls Applies to all sessions.")}</span>
            </div>
          </ResourceForm>
        </Modal>
      )}
      {removing && (
        <Modal
          title={translate("移除 {0}", "Remove {0}", removing.resource.name)}
          onClose={() => {
            if (busy !== "remove") setRemoving(null);
          }}
        >
          <p>
            {translate("从", "From ")}
            {scopeName(removing.scope)}
            {translate(
              "中移除此规则。完整文件会移至所在空间的 .lumo 回收目录，可手动恢复。",
              "Removes this rule. Complete files will be moved to the .lumo recycle directory of the space, manually recoverable.",
            )}
          </p>
          <p className="rule-remove-path">{removing.resource.path}</p>
          <div className="modal-actions">
            <Button
              className="secondary"
              disabled={busy === "remove"}
              onClick={() => setRemoving(null)}
            >
              {translate("取消", "Cancel")}
            </Button>
            <Button
              className="primary"
              disabled={busy === "remove"}
              loading={busy === "remove"}
              onClick={() => {
                setBusy("remove");
                void call("remove_resource", {
                  cwd: removing.scope.root,
                  path: removing.resource.path,
                })
                  .then(async () => {
                    const latest = useHub.getState();
                    latest.update({
                      resources: latest.resources.filter(
                        (item) => item.id !== removing.resource.id,
                      ),
                    });
                    setRemoving(null);
                    await s.scan(removing.scope.root);
                  })
                  .catch((error) => s.notify(errorText(error)))
                  .finally(() => setBusy(""));
              }}
            >
              {busy === "remove"
                ? translate("正在移除…", "Removing...")
                : translate("确认移除", "Confirm Remove")}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
