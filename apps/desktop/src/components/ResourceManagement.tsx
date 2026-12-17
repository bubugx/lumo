import { useEffect, useRef, useState } from "react";
import { Button, Empty } from "@lumo/ui";
import { Download, Plug, Plus, Search, Sparkles } from "lucide-react";
import { call, errorText } from "../lib/bridge";
import type { ResourceScope } from "../lib/resource-scope";
import type { Resource } from "../lib/types";
import type { SettingsTarget } from "../lib/settings-navigation";
import { useHub } from "../lib/store";
import { ManagementSearch, matchesSearch } from "./ManagementSearch";
import { McpAuthorization } from "./McpAuthorization";
import { McpForm } from "./McpForm";
import { Modal } from "./Modal";
import { RefreshButton } from "./RefreshButton";
import { ResourceForm } from "./ResourceForm";
import {
  ResourceScopeControls,
  ResourceScopeInfo,
  scopeLabel,
  useResourceScope,
} from "./ResourceScopeControls";

type Entry = { resource?: Resource; scope: ResourceScope };
function serviceEntries(content: string): [string, Record<string, unknown>][] {
  try {
    const document = JSON.parse(content);
    return Object.entries(document?.mcpServers ?? document ?? {}).filter(
      (entry): entry is [string, Record<string, unknown>] =>
        !!entry[0].trim() && !!entry[1] && typeof entry[1] === "object" && !Array.isArray(entry[1]),
    );
  } catch {
    return [];
  }
}

export function Resources({ kind, target }: { kind: "mcp" | "skill"; target?: SettingsTarget }) {
  const state = useResourceScope(kind);
  const [editor, setEditor] = useState<Entry | null>(null);
  const [removing, setRemoving] = useState<Entry | null>(null);
  const [busy, setBusy] = useState("");
  const [query, setQuery] = useState("");
  const handledTarget = useRef<SettingsTarget | undefined>(undefined);
  const title = kind === "mcp" ? "MCP 工具" : "Skills";
  const Icon = kind === "mcp" ? Plug : Sparkles;
  useEffect(() => {
    if (!target?.itemId || handledTarget.current === target) return;
    const entry = state.entries.find(({ resource }) => resource.id === target.itemId);
    if (!entry) return;
    handledTarget.current = target;
    state.selectResource(entry.resource);
    setQuery("");
    setEditor(entry);
  }, [target, state]);
  const resources = state.visible
    .map(({ resource, scope }) => {
      const servers = kind === "mcp" ? serviceEntries(resource.content) : [];
      const label = servers.length === 1 ? servers[0][0] : resource.name;
      return { resource, scope, servers, label };
    })
    .filter(({ resource, label, servers }) =>
      matchesSearch(query, label, resource.path, ...servers.map(([name]) => name)),
    );
  const save = async (name: string, content: string) => {
    if (!editor) return;
    const { resource, scope } = editor;
    if (!scope.root && scope.kind !== "global") throw Error("请先将资源所在目录添加为项目");
    if (resource) {
      await call("write_workspace_file", { cwd: scope.root, path: resource.path, content });
    } else {
      await call("create_resource", {
        kind,
        name,
        content,
        ...(scope.kind === "project" ? { cwd: scope.root } : {}),
      });
    }
    await useHub.getState().scan(scope.root || undefined);
    setEditor(null);
  };
  const importFiles = async () => {
    if (busy || !state.canCreate) return;
    const destination = state.scope;
    setBusy("import");
    let imported = 0;
    const failures: string[] = [];
    try {
      const paths = await call<string[]>("pick_skill_sources");
      for (const path of [...new Set(paths || [])]) {
        try {
          const resource = await call<Resource>("import_resource", {
            kind,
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
        await useHub.getState().scan(destination.root || undefined);
        await useHub.getState().save();
      }
      if (imported || failures.length)
        useHub
          .getState()
          .notify(
            [
              imported ? `已导入 ${imported} 项到${scopeLabel(destination, title)}` : "",
              ...failures,
            ]
              .filter(Boolean)
              .join("\n"),
          );
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      setBusy("");
    }
  };
  return (
    <>
      <div className="settings-heading">
        <div>
          <h1>{title}</h1>
          <p>
            全局{title}适用于所有会话，项目{title}仅在关联项目中加载。
          </p>
        </div>
        <RefreshButton
          className="secondary"
          title={`刷新${title}`}
          loading={state.scanning}
          disabled={!state.canCreate}
          onRefresh={() => useHub.getState().scan(state.scope.root || undefined)}
        />
        {kind === "skill" && (
          <Button
            className="secondary"
            loading={busy === "import"}
            disabled={!!busy || state.scanning || !state.canCreate}
            onClick={() => void importFiles()}
          >
            <Download size={14} />
            导入
          </Button>
        )}
        <Button
          className="primary"
          disabled={state.scanning || !state.canCreate}
          onClick={() => setEditor({ scope: state.scope })}
        >
          <Plus size={15} />
          添加
        </Button>
      </div>
      <ResourceScopeControls state={state} label={title} onChange={() => setQuery("")}>
        <div className="management-toolbar">
          <ManagementSearch
            value={query}
            onChange={setQuery}
            label={`搜索${state.view === "global" ? "全局" : "项目"}${title}`}
          />
          <span className="management-result-count">{resources.length} 项</span>
        </div>
        <div className={kind === "mcp" ? "mcp-grid" : "resource-list"}>
          {resources.map(({ resource, scope, label, servers }) => (
            <section key={resource.id} className={kind === "mcp" ? "mcp-card" : "resource-item"}>
              <article className={kind === "mcp" ? "mcp-card-header" : "setting-row"}>
                <span className="management-resource-icon">
                  <Icon size={17} />
                </span>
                <div>
                  <strong title={label}>{label}</strong>
                  <p className="resource-origin" title={resource.path}>
                    {scopeLabel(scope, title)} · {scope.relativePath}
                  </p>
                </div>
                <Button
                  className={`toggle ${resource.enabled ? "on" : ""}`}
                  aria-label={`${resource.enabled ? "停用" : "启用"} ${label}`}
                  aria-pressed={resource.enabled}
                  onClick={() => {
                    const hub = useHub.getState();
                    hub.update({
                      resources: hub.resources.map((item) =>
                        item.id === resource.id ? { ...item, enabled: !item.enabled } : item,
                      ),
                    });
                  }}
                >
                  <span />
                </Button>
                <Button
                  className="secondary"
                  aria-label={`编辑 ${label}`}
                  disabled={!scope.root}
                  onClick={() => setEditor({ resource, scope })}
                >
                  编辑
                </Button>
                <Button
                  className="secondary"
                  aria-label={`移除 ${label}`}
                  disabled={!!busy || !scope.root}
                  onClick={() => setRemoving({ resource, scope })}
                >
                  移除
                </Button>
              </article>
              {kind === "mcp" && (
                <div
                  className="mcp-card-servers"
                  role={servers.length > 1 ? "region" : undefined}
                  aria-label={servers.length > 1 ? `${label} 的服务` : undefined}
                  tabIndex={servers.length > 1 ? 0 : undefined}
                >
                  {servers.length ? (
                    servers.map(([name, config]) => {
                      const endpoint = String(config.url || config.command || "");
                      return (
                        <div className="mcp-server" key={name}>
                          <div
                            className="mcp-server-address"
                            title={endpoint ? `${name} · ${endpoint}` : name}
                          >
                            {servers.length > 1 && <strong>{name}</strong>}
                            <span>{endpoint || "尚未设置服务地址"}</span>
                          </div>
                          <McpAuthorization
                            name={name}
                            config={config}
                            enabled={resource.enabled}
                          />
                        </div>
                      );
                    })
                  ) : (
                    <p className="mcp-unconfigured">尚未配置服务，请编辑配置</p>
                  )}
                </div>
              )}
            </section>
          ))}
        </div>
        {!resources.length && (
          <Empty
            image={query ? <Search /> : <Icon />}
            size="compact"
            title={
              state.scanning
                ? `正在读取${title}…`
                : query
                  ? `没有匹配的${title}`
                  : state.view === "global"
                    ? `还没有全局${title}`
                    : !state.projectId
                      ? "还没有项目"
                      : `该项目还没有${title}`
            }
          >
            {!state.scanning && (query || state.canCreate) && (
              <Button
                className="secondary"
                onClick={() => (query ? setQuery("") : setEditor({ scope: state.scope }))}
              >
                {query ? "清除搜索" : `添加${state.view === "global" ? "全局" : "项目"}${title}`}
              </Button>
            )}
          </Empty>
        )}
      </ResourceScopeControls>
      {editor && (
        <Modal
          title={`${editor.resource ? "编辑" : "添加"}${scopeLabel(editor.scope, title)}`}
          onClose={() => setEditor(null)}
        >
          {kind === "mcp" ? (
            <McpForm
              content={editor.resource?.content}
              onSave={save}
              onCancel={() => setEditor(null)}
            >
              <ResourceScopeInfo scope={editor.scope} label={title} />
            </McpForm>
          ) : (
            <ResourceForm
              kind={kind}
              resource={editor.resource}
              onSave={save}
              onCancel={() => setEditor(null)}
            >
              <ResourceScopeInfo scope={editor.scope} label={title} />
            </ResourceForm>
          )}
        </Modal>
      )}
      {removing?.resource && (
        <Modal
          title={`移除 ${removing.resource.name}`}
          onClose={() => {
            if (busy !== "remove") setRemoving(null);
          }}
        >
          <p>
            从{scopeLabel(removing.scope, title)}中移除此资源。完整文件会移至所在空间的 .lumo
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
                const { resource, scope } = removing;
                setBusy("remove");
                void call("remove_resource", { cwd: scope.root, path: resource!.path })
                  .then(async () => {
                    const hub = useHub.getState();
                    hub.update({
                      resources: hub.resources.filter((item) => item.id !== resource!.id),
                    });
                    setRemoving(null);
                    await hub.scan(scope.root);
                  })
                  .catch((error) => useHub.getState().notify(errorText(error)))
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
