import { getLocale, t as translate } from "../lib/i18n";
import { Empty } from "@lumo/ui";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { ManagementSearch, matchesSearch } from "./ManagementSearch";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ResourceScope } from "../lib/resource-scope";
import { knowledgeImportName } from "../lib/knowledge-import-name";
import {
  ResourceScopeControls,
  ResourceScopeInfo,
  useResourceScope,
} from "./ResourceScopeControls";
import type { SettingsTarget } from "../lib/settings-navigation";
import { BookOpen, Download, FileText, FolderOpen, Globe2, Plus, RefreshCw, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { call, chooseDirectory, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { Resource } from "../lib/types";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { KnowledgeRetrieval } from "./KnowledgeRetrieval";
export type KnowledgeSource = {
  kind: "files" | "directory" | "website" | "text";
  paths?: string[];
  url?: string;
  text?: string;
  maxPages?: number;
};
type KnowledgeInfo = {
  lumoKnowledge: number;
  name: string;
  sources: KnowledgeSource[];
  documents: number;
  chunks: number;
  indexedAt: number;
  warnings: string[];
};
type Hit = {
  id: string;
  title: string;
  source: string;
  position: number;
  text: string;
  retrieval: string[];
};
type SearchResult = { results: Hit[]; mode: string; notice?: string };
export const knowledgeExtensions = [
  "md",
  "mdx",
  "txt",
  "rst",
  "adoc",
  "html",
  "htm",
  "pdf",
  "docx",
  "csv",
  "json",
];
export function knowledgeInfo(resource: Resource): KnowledgeInfo {
  try {
    const parsed = JSON.parse(resource.content);
    if (parsed.lumoKnowledge === 1 && Array.isArray(parsed.sources)) return parsed;
  } catch {
    /* Legacy Markdown stays editable and is indexed on demand. */
  }
  return {
    lumoKnowledge: 1,
    name: resource.name,
    sources: [{ kind: "text", text: resource.content }],
    documents: 1,
    chunks: 0,
    indexedAt: 0,
    warnings: [],
  };
}
export async function pickKnowledgeFiles() {
  const value = await open({
    title: translate("导入知识文档", "Import knowledge documents"),
    multiple: true,
    filters: [
      { name: translate("知识文档", "Knowledge Document"), extensions: knowledgeExtensions },
    ],
  });
  return value ? (Array.isArray(value) ? value : [value]) : [];
}
export function KnowledgeLibrary({ target }: { target?: SettingsTarget }) {
  const s = useHub();
  const scopeState = useResourceScope("knowledge");
  const [editorScope, setEditorScope] = useState<ResourceScope>();
  const handledTarget = useRef<SettingsTarget | undefined>(undefined);
  const searchVersion = useRef(0);
  const [busy, setBusy] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>();
  const [retrieval, setRetrieval] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Resource | null>();
  const resources = scopeState.visible.map(({ resource }) => resource);
  const matchingResources = resources.filter((resource) =>
    matchesSearch(query, resource.name, resource.path),
  );
  const searchDisabled = !!busy || scopeState.scanning || !query.trim() || !resources.length;
  const changeQuery = useCallback((value: string) => {
    searchVersion.current++;
    setBusy((current) => (current === "search" ? "" : current));
    setQuery(value);
    setHits(undefined);
    setError("");
  }, []);
  useEffect(() => {
    if (!target?.itemId || handledTarget.current === target) return;
    const entry = scopeState.entries.find(({ resource }) => resource.id === target.itemId);
    if (!entry) return;
    handledTarget.current = target;
    scopeState.selectResource(entry.resource);
    changeQuery("");
    setEditorScope(entry.scope);
    setEditing(entry.resource);
  }, [target, scopeState, changeQuery]);
  const beginEdit = (resource?: Resource) => {
    setEditorScope(resource ? scopeState.resourceScope(resource) : scopeState.scope);
    setEditing(resource || null);
  };
  useEffect(() => {
    changeQuery("");
  }, [scopeState.view, scopeState.projectId, changeQuery]);
  const rootFor = (resource: Resource) => scopeState.resourceScope(resource).root;
  const persist = async (
    name: string,
    sources: KnowledgeSource[],
    resource?: Resource,
    destination = editorScope || scopeState.scope,
  ) => {
    const cwd = resource ? rootFor(resource) : destination.root;
    if (!cwd)
      throw Error(
        translate(
          "请先选择已添加的项目，再管理此知识库",
          "Please select the added items before managing this knowledge base",
        ),
      );
    const result = await call<Resource>("save_knowledge", {
      path: resource?.path || null,
      name,
      sources,
      cwd: resource || destination.kind === "project" ? cwd : null,
    });
    setHits(undefined);
    const latest = useHub.getState();
    latest.update({
      resources: [
        ...latest.resources.filter((r) => r.id !== result.id),
        { ...result, enabled: resource?.enabled ?? true },
      ],
    });
    await latest.scan(cwd);
    return result;
  };
  const importFiles = async () => {
    if (busy || !scopeState.canCreate) return;
    const destination = scopeState.scope;
    setBusy("import");
    setError("");
    try {
      const paths = await pickKnowledgeFiles();
      if (!paths.length) return;
      const name = knowledgeImportName(paths);
      const result = await persist(name, [{ kind: "files", paths }], undefined, destination);
      s.notify(
        translate("已解析 {0} 份文档", "{0} documents parsed", knowledgeInfo(result).documents),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const search = async () => {
    if (searchDisabled) return;
    const version = ++searchVersion.current;
    setBusy("search");
    setHits(undefined);
    setError("");
    try {
      // A document can match even when its knowledge base name and path do not.
      const scopes = new Map<string, string[]>();
      for (const { resource, scope } of scopeState.visible) {
        const cwd = scope.root;
        if (!cwd)
          throw new Error(
            translate("知识库 {0} 的项目不可用", "KnowledgeLibrary · Knowledge library {0} is unavailable for project.", resource.name),
          );
        scopes.set(cwd, [...(scopes.get(cwd) || []), resource.path]);
      }
      const results = await Promise.all(
        [...scopes].map(([cwd, paths]) =>
          call<SearchResult>("search_knowledge", { paths, query: query.trim(), cwd }),
        ),
      );
      if (searchVersion.current !== version) return;
      setHits(results.flatMap((result) => result.results));
      recordFeatureUsage("feature_knowledge");
      setRetrieval(
        results.some((result) => result.mode === "hybrid")
          ? translate("全文 + 本地语义检索", "Full text + local semantic search")
          : translate("全文检索", "Full-text search"),
      );
      const notices = [...new Set(results.map((result) => result.notice).filter(Boolean))];
      if (notices.length) setRetrieval((label) => `${label} · ${notices.join("；")}`);
    } catch (e) {
      if (searchVersion.current === version) setError(errorText(e));
    } finally {
      if (searchVersion.current === version) setBusy("");
    }
  };
  return (
    <>
      <div className="settings-heading">
        <div>
          <h1>{translate("知识库", "Knowledge base")}</h1>
          <p>
            {translate(
              "全局知识库适用于所有会话，项目知识库仅在关联项目中加载。",
              "The global knowledge base applies to all sessions, and the project knowledge bank is only loaded into associated projects.",
            )}
          </p>
        </div>
        <div className="heading-actions">
          <UiButton
            className="secondary"
            disabled={!!busy || scopeState.scanning || !scopeState.canCreate}
            onClick={() => void importFiles()}
          >
            <Download size={14} />
            {translate("导入文档", "Import Document")}
          </UiButton>
          <UiButton
            className="primary"
            disabled={!!busy || scopeState.scanning || !scopeState.canCreate}
            onClick={() => beginEdit()}
          >
            <Plus size={14} />
            {translate("添加", "Composer Controls")}
          </UiButton>
        </div>
      </div>
      <ResourceScopeControls
        state={scopeState}
        label={translate("知识库", "Knowledge base")}
        panelIntro={<KnowledgeRetrieval resources={resources} />}
        onChange={() => changeQuery("")}
      >
        <form
          className="management-toolbar knowledge-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <ManagementSearch
            value={query}
            onChange={changeQuery}
            label={translate(
              "搜索{0}知识库",
              "Search {0} knowledge library",
              scopeState.view === "global"
                ? translate("全局", "Global Knowledge Library")
                : translate("项目", "Project"),
            )}
          />
          <UiButton
            type="submit"
            className="secondary"
            loading={busy === "search"}
            disabled={searchDisabled}
          >
            {translate("检索", "Search")}
          </UiButton>
        </form>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        {hits && (
          <section
            className="knowledge-results"
            aria-label={translate("知识库检索结果", "Knowledge library search results")}
          >
            <p className="knowledge-retrieval-note">{retrieval}</p>
            <div className="knowledge-results-heading">
              <strong>
                {hits.length
                  ? translate("{0} 个相关片段", "{0} related fragments", hits.length)
                  : translate(
                      "没有匹配的片段，试试其他关键词",
                      "KnowledgeLibrary · No matching fragment, try other keywords.",
                    )}
              </strong>
              <UiButton
                className="icon-button"
                title={translate("收起检索结果", "Collapse search results")}
                onClick={() => setHits(undefined)}
              >
                <X size={14} />
              </UiButton>
            </div>
            {hits.map((hit) => (
              <details key={hit.id}>
                <summary>
                  <FileText size={14} />
                  <span>
                    {hit.title}
                    <small>
                      {translate("片段 ", "Snippet ")}
                      {hit.position} · {hit.source}
                    </small>
                  </span>
                </summary>
                <p>{hit.text}</p>
              </details>
            ))}
          </section>
        )}
        {matchingResources.map((resource) => {
          const info = knowledgeInfo(resource);
          return (
            <section className="resource-item" key={resource.id}>
              <article className="setting-row">
                <BookOpen size={19} />
                <div>
                  <strong>{resource.name}</strong>
                  <p className="resource-origin" title={resource.path}>
                    {scopeState.resourceScope(resource).relativePath}
                  </p>
                  <p>
                    {info.documents}
                    {translate(" 份文档", " Documents ")}
                    {info.chunks
                      ? translate(" · {0} 个片段", " · {0} fragments", info.chunks)
                      : ""} ·{" "}
                    {info.indexedAt
                      ? translate(
                          "更新于 {0}",
                          "Updated on {0}",
                          new Date(info.indexedAt * 1000).toLocaleString(getLocale()),
                        )
                      : translate("首次使用时建立索引", "Create index on first use")}
                  </p>
                </div>
                <UiButton
                  className={`toggle ${resource.enabled ? "on" : ""}`}
                  aria-label={`${resource.enabled ? translate("停用", "Disable") : translate("启用", "Enable")} ${resource.name}`}
                  onClick={() =>
                    s.update({
                      resources: s.resources.map((r) =>
                        r.id === resource.id ? { ...r, enabled: !r.enabled } : r,
                      ),
                    })
                  }
                >
                  <span />
                </UiButton>
                <UiButton
                  loading={busy === resource.id}
                  className="secondary"
                  title={translate("更新 {0} 索引", "Updating {0} index", resource.name)}
                  disabled={!!busy || !rootFor(resource)}
                  onClick={() => {
                    setBusy(resource.id);
                    setError("");
                    void persist(resource.name, info.sources, resource)
                      .then(() => s.notify(translate("索引已更新", "Index updated")))
                      .catch((e) => setError(errorText(e)))
                      .finally(() => setBusy(""));
                  }}
                >
                  <RefreshCw size={14} />
                </UiButton>
                <UiButton
                  className="secondary"
                  disabled={!!busy || !rootFor(resource)}
                  onClick={() => beginEdit(resource)}
                >
                  {translate("编辑", "Edit Knowledge Library")}
                </UiButton>
              </article>
              {!!info.warnings?.length && (
                <details className="knowledge-warnings">
                  <summary>
                    {info.warnings.length}
                    {translate(" 项导入提示", " Importing items prompt")}
                  </summary>
                  {info.warnings.map((warning, i) => (
                    <p key={i}>{warning}</p>
                  ))}
                </details>
              )}
            </section>
          );
        })}
        {!matchingResources.length && !hits && busy !== "search" && (
          <Empty
            image={<BookOpen />}
            size="compact"
            title={
              scopeState.scanning
                ? translate("正在读取知识库…", "Reading knowledge library…")
                : resources.length
                  ? translate(
                      "没有匹配名称或路径的知识库",
                      "KnowledgeLibrary · No matching knowledge library with name or path.",
                    )
                  : scopeState.view === "global"
                    ? translate("还没有全局知识库", "There is no global knowledge library")
                    : !scopeState.projectId
                      ? translate("还没有项目", "There's no project.")
                      : translate("该项目还没有知识库", "This project does not have a knowledge library")
            }
            description={
              resources.length
                ? translate(
                    "按回车检索文档内容。",
                    "Press Enter to search document content.",
                  )
                : scopeState.canCreate
                  ? translate(
                      "添加文档，随时检索与引用。",
                      "KnowledgeLibrary · Add document, search and cite anytime.",
                    )
                  : undefined
            }
          >
            {!resources.length && scopeState.canCreate && (
              <UiButton
                className="secondary"
                disabled={scopeState.scanning}
                onClick={() => beginEdit()}
              >
                {translate(
                  "添加{0}知识库",
                  "Add {0} knowledge library",
                  scopeState.view === "global"
                    ? translate("全局", "Global Knowledge Library")
                    : translate("项目", "Project"),
                )}
              </UiButton>
            )}
          </Empty>
        )}
      </ResourceScopeControls>
      {editing !== undefined && (
        <Modal
          title={translate(
            "{0}{1}知识库",
            "{0}{1} knowledge library",
            editing ? translate("编辑", "Edit Knowledge Library") : translate("添加", "Composer Controls"),
            editorScope?.kind === "global"
              ? translate("全局", "Global Knowledge Library")
              : translate("项目", "Project"),
          )}
          onClose={() => setEditing(undefined)}
        >
          {editorScope && (
            <ResourceScopeInfo scope={editorScope} label={translate("知识库", "Knowledge base")} />
          )}
          <KnowledgeForm
            resource={editing || undefined}
            onClose={() => setEditing(undefined)}
            onSave={async (name, sources) => {
              await persist(name, sources, editing || undefined);
              setEditing(undefined);
            }}
          />
        </Modal>
      )}
    </>
  );
}
function KnowledgeForm({
  resource,
  onClose,
  onSave,
}: {
  resource?: Resource;
  onClose: () => void;
  onSave: (name: string, sources: KnowledgeSource[]) => Promise<void>;
}) {
  const info = resource ? knowledgeInfo(resource) : undefined;
  const [name, setName] = useState(resource?.name || "");
  const [sources, setSources] = useState<KnowledgeSource[]>(
    info?.sources || [{ kind: "files", paths: [] }],
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const patch = (i: number, change: Partial<KnowledgeSource>) =>
    setSources((all) => all.map((source, j) => (i === j ? { ...source, ...change } : source)));
  const sourceType = (i: number) => (
    <Select
      label={translate("来源 {0} 类型", "Source {0} type", i + 1)}
      value={sources[i].kind}
      disabled={busy}
      options={[
        { value: "files", label: translate("文档", "Document") },
        { value: "directory", label: translate("文档目录", "Document Directory") },
        { value: "website", label: translate("网页站点", "Web Sites") },
        { value: "text", label: translate("手动内容", "Manual Contents") },
      ]}
      onValueChange={(kind) => patch(i, { kind: kind as KnowledgeSource["kind"] })}
    />
  );
  const removeSource = (i: number) => (
    <UiButton
      type="button"
      className="icon-button"
      title={translate("移除来源 {0}", "Remove source {0}", i + 1)}
      disabled={busy || sources.length === 1}
      onClick={() => setSources((all) => all.filter((_, j) => j !== i))}
    >
      <X size={14} />
    </UiButton>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError("");
        setBusy(true);
        void onSave(name, sources)
          .catch((e) => setError(errorText(e)))
          .finally(() => setBusy(false));
      }}
      className="knowledge-form"
    >
      <div className={`knowledge-name-row ${sources.length > 1 ? "has-remove" : ""}`}>
        <label>
          {translate("名称", "Name")}
          <UiInput
            aria-label={translate("知识库名称", "Knowledge bank name")}
            autoFocus
            required
            maxLength={100}
            value={name}
            disabled={busy}
            placeholder={translate("例如：产品文档", "For example: product documentation")}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          {translate("文档类型", "Document Type ")}
          {sourceType(0)}
        </label>
        {sources.length > 1 && removeSource(0)}
      </div>
      <div className="knowledge-sources">
        {sources.map((source, i) => (
          <section className="knowledge-source" key={i}>
            {i > 0 && (
              <div className="knowledge-source-heading">
                {sourceType(i)}
                {removeSource(i)}
              </div>
            )}
            {source.kind === "files" || source.kind === "directory" ? (
              <>
                <UiButton
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void (
                      source.kind === "files"
                        ? pickKnowledgeFiles()
                        : chooseDirectory(
                            translate("选择知识文档目录", "Choose knowledge library directory"),
                          ).then((p) => (p ? [p] : []))
                    )
                      .then((paths) => {
                        if (paths.length) {
                          patch(i, { paths });
                          if (!name)
                            setName(knowledgeImportName(paths, source.kind === "directory"));
                        }
                      })
                      .catch((e) => setError(errorText(e)))
                  }
                >
                  {source.kind === "files" ? <FileText size={14} /> : <FolderOpen size={14} />}
                  {translate("选择", " Selection ")}
                  {source.kind === "files"
                    ? translate("文档（可多选）", "Select knowledge library documents")
                    : translate("目录", "Folder")}
                </UiButton>
                <ul className="knowledge-paths">
                  {source.paths?.map((path) => (
                    <li key={path} title={path}>
                      {path}
                    </li>
                  ))}
                </ul>
              </>
            ) : source.kind === "website" ? (
              <div className="knowledge-website">
                <label>
                  <span>
                    <Globe2 size={13} />
                    {translate("文档地址", "Document Address")}
                  </span>
                  <UiInput
                    aria-label={translate("来源 {0} 网页地址", "Knowledge library source {0} URL", i + 1)}
                    required
                    disabled={busy}
                    value={source.url || ""}
                    placeholder="docs.example.com/guide/"
                    onChange={(e) => patch(i, { url: e.target.value })}
                  />
                </label>
                <label>
                  {translate("最多页数", "Maximum number of pages")}
                  <UiInput
                    aria-label={translate(
                      "来源 {0} 最多页数",
                      "Source {0} maximum page count",
                      i + 1,
                    )}
                    type="number"
                    min={1}
                    max={100}
                    disabled={busy}
                    value={source.maxPages || 20}
                    onChange={(e) => patch(i, { maxPages: Number(e.target.value) })}
                  />
                </label>
                <small>
                  {translate(
                    "仅抓取同站点、同目录下的文档链接。登录后页面或依赖脚本的内容请导出文档后导入。",
                    "Only grabs document links within the same site and directory. Content on pages or scripts that require export and import after login.",
                  )}
                </small>
              </div>
            ) : (
              <label>
                {translate("内容", "Content")}
                <UiTextarea
                  aria-label={translate("来源 {0} 内容", "Source {0} content", i + 1)}
                  required
                  disabled={busy}
                  className="resource-editor"
                  value={source.text || ""}
                  onChange={(e) => patch(i, { text: e.target.value })}
                  placeholder={translate(
                    "粘贴知识内容，保存后按片段检索…",
                    "KnowledgeLibrary · Paste knowledge content, save and search by fragment…",
                  )}
                />
              </label>
            )}
          </section>
        ))}
      </div>
      <UiButton
        type="button"
        className="text-button"
        disabled={busy || sources.length >= 30}
        onClick={() => setSources((all) => [...all, { kind: "files", paths: [] }])}
      >
        <Plus size={14} />
        {translate("添加来源", "Add Source")}
      </UiButton>
      <p className="form-hint">
        {translate(
          "保存时解析并建立本地索引；Agent 只读取查询命中的片段。源文档保持原样，内容更新后可手动刷新索引。",
          "Parse and establish local indexes when saving; Agents only read fragments matching queries. Source documents remain unchanged, and content updates can be manually refreshed.",
        )}
      </p>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="modal-actions">
        <UiButton type="button" className="secondary" disabled={busy} onClick={onClose}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton loading={busy} className="primary" disabled={busy || !name.trim()}>
          {busy ? (
            <>{translate("解析中…", "Parsing...")}</>
          ) : (
            translate("保存并解析", "Save and parsing")
          )}
        </UiButton>
      </div>
    </form>
  );
}
import { recordFeatureUsage } from "../lib/usage";
