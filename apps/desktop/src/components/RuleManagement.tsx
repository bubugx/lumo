import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Empty } from "@lumo/ui";
import { Download, FileText, Plus, Search } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { resourceScope, type ResourceScope } from "../lib/resource-scope";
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
    ? "全局规则"
    : scope.workspace
      ? `项目规则 · ${scope.workspace.name}`
      : "未关联项目";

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
  const rules = useMemo(
    () =>
      s.resources
        .filter((resource) => resource.kind === "rule")
        .map((resource) => ({
          resource,
          scope: resourceScope(resource, s.libraryRoot, s.workspaces),
        })),
    [s.resources, s.libraryRoot, s.workspaces],
  );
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
      if (!scope.root) throw Error("请先将规则所在目录添加为项目，再编辑规则");
      await call("write_workspace_file", { cwd: scope.root, path: resource.path, content });
    } else {
      if (scope.kind === "project" && !scope.root) throw Error("请选择所属项目");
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
        title: `导入${scopeName(destination)}`,
        multiple: true,
        filters: [{ name: "Markdown 文档", extensions: ["md", "txt"] }],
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
          [imported ? `已导入 ${imported} 项到${scopeName(destination)}` : "", ...failures]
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
          <h1>规则</h1>
          <p>全局规则适用于所有会话，项目规则仅在关联项目中加载。</p>
        </div>
        <RefreshButton
          className="secondary"
          title="刷新规则"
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
          导入
        </Button>
        <Button
          className="primary"
          disabled={scanning || !canCreate}
          onClick={() => setEditor({ scope })}
        >
          <Plus size={15} />
          添加
        </Button>
      </div>
      <div className="plugin-view-tabs rule-scope-tabs" role="tablist" aria-label="规则范围">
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
            {value === "global" ? "全局规则" : "项目规则"}
          </Button>
        ))}
      </div>
      <section
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${view}`}
        aria-busy={scanning}
        tabIndex={0}
      >
        {view === "project" && (
          <div className="rule-project-scope">
            {!!selectedProject && (
              <Select
                label="所属项目"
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
                          label: "未关联项目",
                          description: "目录尚未添加为项目",
                        },
                      ]
                    : []),
                ]}
              />
            )}
            <p title={workspace?.path}>
              {workspace?.path ||
                (selectedProject === unassignedProject
                  ? "将规则所在目录添加为项目后，即可编辑和移除规则。"
                  : "先在工作台添加项目，再管理项目规则。")}
            </p>
          </div>
        )}
        <div className="management-toolbar">
          <ManagementSearch
            value={query}
            onChange={setQuery}
            label={view === "global" ? "搜索全局规则" : "搜索项目规则"}
          />
          <span className="management-result-count">{visible.length} 项</span>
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
                  aria-label={`${resource.enabled ? "停用" : "启用"} ${resource.name}`}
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
                  aria-label={`编辑 ${resource.name}`}
                  disabled={!scope.root}
                  onClick={() => setEditor({ resource, scope })}
                >
                  编辑
                </Button>
                <Button
                  className="secondary"
                  aria-label={`移除 ${resource.name}`}
                  disabled={!!busy || !scope.root}
                  onClick={() => setRemoving({ resource, scope })}
                >
                  移除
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
                ? "正在读取规则…"
                : query
                  ? "没有匹配的规则"
                  : view === "global"
                    ? "还没有全局规则"
                    : !selectedProject
                      ? "还没有项目"
                      : "该项目还没有规则"
            }
          >
            {!scanning && (query || canCreate) && (
              <Button
                className="secondary"
                onClick={() => (query ? setQuery("") : setEditor({ scope }))}
              >
                {query ? "清除搜索" : view === "global" ? "添加全局规则" : "添加项目规则"}
              </Button>
            )}
          </Empty>
        )}
      </section>
      {editor && (
        <Modal
          title={`${editor.resource ? "编辑" : "添加"}${editor.scope.kind === "global" ? "全局规则" : "项目规则"}`}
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
              <span>{editor.scope.root || "适用于所有会话"}</span>
            </div>
          </ResourceForm>
        </Modal>
      )}
      {removing && (
        <Modal
          title={`移除 ${removing.resource.name}`}
          onClose={() => {
            if (busy !== "remove") setRemoving(null);
          }}
        >
          <p>
            从{scopeName(removing.scope)}中移除此规则。完整文件会移至所在空间的 .lumo
            回收目录，可手动恢复。
          </p>
          <p className="rule-remove-path">{removing.resource.path}</p>
          <div className="modal-actions">
            <Button
              className="secondary"
              disabled={busy === "remove"}
              onClick={() => setRemoving(null)}
            >
              取消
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
              {busy === "remove" ? "正在移除…" : "确认移除"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
