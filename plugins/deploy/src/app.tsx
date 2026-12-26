import { uiText as t, useUiLocale } from "@lumo/ui/locale";
import { Modal as SharedModal } from "@lumo/ui/dialog";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Input, Textarea, Checkbox, Empty, message, confirmAction } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import {
  Server,
  Network,
  LayoutDashboard,
  Activity,
  Terminal,
  Plus,
  RefreshCw,
  ArrowUpRight,
  Pencil,
  Trash2,
  Check,
  ShieldCheck,
  FolderUp,
  FolderDown,
  Play,
  Square,
  RotateCcw,
  Send,
  Search,
  ChevronRight,
  Settings2,
} from "lucide-react";
import {
  terminalStates,
  mergeJob,
  statusNames,
  stageNames,
  serverLabel,
  environmentMembers,
  validateServer,
} from "./model.ts";
const invoke = (action, args: any = {}) => window.lumo.invoke("deploy." + action, args);
const uid = () =>
  globalThis.crypto?.randomUUID?.() || `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const options = (items) => items.map(([value, label]) => ({ value, label }));
const blankServer: Record<string, any> = {
  name: "",
  host: "",
  port: 22,
  username: "root",
  os: "posix",
  auth: "password",
  password: "",
  privateKey: "",
  passphrase: "",
  fingerprint: "",
};
const clock = (time) =>
  time ? new Date(time).toLocaleString(document.documentElement.lang || "zh-CN") : "—";
function Field({ label, children, wide = false }: any) {
  return (
    <label className={wide ? "field wide" : "field"}>
      <span>{label}</span>
      {children}
    </label>
  );
}
const Modal = (props) => <SharedModal {...props} className="deploy-dialog" />;
function Status({ job }: any) {
  return (
    <span className={`status ${job.status}`}>
      <i />
      {statusNames[job.status] || job.status}
    </span>
  );
}
function App() {
  useUiLocale();
  const [catalog, setCatalog] = useState<any>({ servers: [], environments: [] }),
    [context, setContext] = useState<any>({ environment: null, servers: [] }),
    [session, setSession] = useState<any>({}),
    [page, setPage] = useState("overview"),
    [loading, setLoading] = useState(true),
    [refreshingView, setRefreshingView] = useState(false),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [modal, setModal] = useState<any>(null),
    [draft, setDraft] = useState<any>(null),
    [jobs, setJobs] = useState<any>([]),
    [selectedJob, setSelectedJob] = useState<any>(null),
    [serverId, setServerId] = useState(""),
    [manager, setManager] = useState("systemd"),
    [serviceName, setServiceName] = useState(""),
    [script, setScript] = useState(""),
    [direction, setDirection] = useState("upload"),
    [remotePath, setRemotePath] = useState(""),
    [localPath, setLocalPath] = useState("");
  const alive = useRef(true),
    refreshing = useRef(false);
  const refresh = async (quiet = false) => {
    if (refreshing.current) return;
    refreshing.current = true;
    if (!quiet) setRefreshingView(true);
    try {
      const [c, ctx, s, j] = await Promise.all([
        invoke("catalog"),
        invoke("context"),
        window.lumo.invoke("context.read"),
        invoke("history"),
      ]);
      if (!alive.current) return;
      setCatalog(c);
      setContext(ctx);
      setSession(s);
      setJobs((previous) =>
        j.map((incoming) =>
          mergeJob(
            previous.find((old) => old.id === incoming.id),
            incoming,
          ),
        ),
      );
      setServerId((prior) =>
        c.servers.some((v) => v.id === prior) ? prior : c.servers[0]?.id || "",
      );
    } catch (e) {
      if (!quiet) message(e.message || String(e), "error");
    } finally {
      refreshing.current = false;
      if (alive.current) setRefreshingView(false);
      if (alive.current) setLoading(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    refresh();
    const timer = setInterval(() => refresh(true), 2500);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!selectedJob) return;
    let active = true;
    const poll = async () => {
      try {
        const j = await invoke("job", { id: selectedJob.id });
        if (active) {
          setSelectedJob((current) => mergeJob(current, j));
          setJobs((previous) =>
            previous.map((item) => (item.id === j.id ? mergeJob(item, j) : item)),
          );
        }
      } catch (e) {
        if (active) message(e.message, "error");
      }
    };
    poll();
    const t = setInterval(poll, 1000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [selectedJob?.id]);
  useEffect(() => {
    let live = true,
      handled = 0,
      generation = 0;
    const focus = async () => {
      const current = ++generation;
      try {
        const resource = await window.lumo.invoke("resource.read");
        if (
          !live ||
          current !== generation ||
          !resource ||
          resource.kind !== "deployment" ||
          resource.focusRevision === handled
        )
          return;
        const job = await invoke("job", { id: resource.id });
        if (!live || current !== generation) return;
        setPage("history");
        setSelectedJob(job);
        handled = resource.focusRevision;
      } catch (e) {
        if (live && current === generation) message(e.message || String(e), "error");
      }
    };
    void focus();
    const off = window.lumo.on("resource.changed", () => void focus());
    const context = window.lumo.on("context.changed", () => {
      setSelectedJob(null);
      void refresh();
    });
    return () => {
      live = false;
      off();
      context();
    };
  }, []);
  const act = async (fn) => {
    if (busy) return;
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      message(e.message || String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const run = async (action, args) =>
    act(async () => {
      const request: Record<string, any> = { ...args, commandId: uid() };
      const j = await invoke(action, request);
      setSelectedJob(j);
      await refresh(true);
      return j;
    });
  const save = async (e) => {
    e.preventDefault();
    await act(async () => {
      if (modal === "server") {
        const error = validateServer(draft);
        if (error) throw Error(error);
        await invoke("server_save", { ...draft, port: Number(draft.port) });
      } else {
        await invoke("environment_save", draft);
      }
      setModal(null);
      setDraft(null);
      message(t("已保存", "Saved"), "success");
      await refresh();
    });
  };
  const openServer = (s?: Partial<typeof blankServer>) => {
    setDraft({
      ...blankServer,
      ...s,
      password: "",
      privateKey: "",
      passphrase: "",
    });
    setModal("server");
  };
  const openEnvironment = (e?: { name: string; kind: string; stage: string; members: any[] }) => {
    setDraft(
      e ? structuredClone(e) : { name: "", kind: "environment", stage: "development", members: [] },
    );
    setModal("environment");
  };
  const remove = async (kind, item) => {
    if (
      !(await confirmAction(
        t(
          "只移除管理配置，不会删除远端服务器或服务。",
          "This removes the management configuration. Remote servers and services stay in place.",
        ),
        {
          title: t("删除{0}？", "Delete {0}?", item.name),
          confirmText: t("删除", "Delete"),
          danger: true,
        },
      ))
    )
      return;
    await act(async () => {
      await invoke(kind + "_delete", { id: item.id });
      message(t("已删除", "Deleted"), "success");
      await refresh();
    });
  };
  const bind = (environmentId) =>
    act(async () => {
      const ctx = await invoke("bind", { environmentId });
      setContext(ctx);
      message(
        environmentId
          ? t("已选择部署环境", "Deployment environment selected")
          : t("已解除环境关联", "Environment unlinked"),
        "success",
      );
    });
  const dispatch = async () =>
    act(async () => {
      if (!context.environment)
        throw Error(
          t("请先选择当前会话的部署环境", "Choose a deployment environment for this chat first."),
        );
      await window.lumo.invoke("composer.write", {
        text: t(
          "请以部署工程师身份检查当前所选部署环境「{0}」。先用 tools_search 搜索 deploy 并加载部署工具，再通过 deploy_context 核对环境和节点，按任务执行系统检查、部署或集群编排；使用 deploy_job 查询真实结果，完成后核对服务健康并给出部署记录。不要索要或输出连接凭据。",
          "Review the selected deployment environment, {0}, as the deployment engineer. Find and load the deployment tools with tools_search, then verify the environment and nodes with deploy_context. Perform the requested system checks, deployment, or cluster orchestration. Confirm results with deploy_job, check service health, and record the deployment. Do not request or print connection credentials.",
          context.environment.name,
        ),
      });
      message(t("已添加到会话草稿", "Added to the chat draft"), "success");
    });
  const visibleServers = catalog.servers.filter((s) =>
    [s.name, s.host, s.username].some((v) => v.toLowerCase().includes(query.toLowerCase())),
  );
  const running = jobs.filter((j) => !terminalStates.has(j.status));
  const currentServer = catalog.servers.find((s) => s.id === serverId);
  useEffect(() => {
    if (currentServer) setManager(currentServer.os === "windows" ? "windows" : "systemd");
  }, [currentServer?.id, currentServer?.os]);
  const field = (key, label, type = "text", wide = false) => (
    <Field label={label} wide={wide}>
      <Input
        type={type}
        value={draft[key] ?? ""}
        onChange={(e) =>
          setDraft({
            ...draft,
            [key]: e.target.value,
            ...(["host", "port"].includes(key) ? { fingerprint: "" } : {}),
          })
        }
        autoComplete={type === "password" ? "new-password" : "off"}
      />
    </Field>
  );
  const showJob = (j) => setSelectedJob(j);
  return (
    <div className="deploy-app">
      <aside className="deploy-nav">
        <div className="brand">
          <span>
            <Server size={21} />
          </span>
          <strong>{t("部署空间", "Deployment Workspace")}</strong>
        </div>
        <nav>
          {(
            [
              ["overview", t("概览", "Overview"), LayoutDashboard],
              ["servers", t("服务器", "Servers"), Server],
              ["environments", t("环境与集群", "Environments & clusters"), Network],
              ["services", t("服务管理", "Services"), Settings2],
              ["terminal", t("执行与传输", "Run & transfer"), Terminal],
              ["history", t("执行记录", "Run history"), Activity],
            ] as const
          ).map(([id, label, Icon]) => (
            <Button
              key={id}
              className={page === id ? "nav-item active" : "nav-item"}
              aria-current={page === id ? "page" : undefined}
              onClick={() => {
                setPage(id);
                setQuery("");
              }}
            >
              <Icon size={17} />
              <span>{label}</span>
              {id === "history" && running.length > 0 && <b>{running.length}</b>}
            </Button>
          ))}
        </nav>
        <section
          className="nav-environment"
          aria-label={t("会话部署环境", "Chat deployment environment")}
        >
          <Select
            label={t("当前会话部署环境", "Current deployment environment")}
            value={context.environment?.id || ""}
            disabled={busy || !session.sessionId}
            onValueChange={bind}
            options={[
              { value: "", label: t("选择环境", "Choose environment") },
              ...catalog.environments.map((e) => ({
                value: e.id,
                label: `${e.name} · ${stageNames[e.stage] || e.stage}`,
              })),
            ]}
          />
          {context.environment && (
            <span className="muted">
              {t(
                "{0} 个节点",
                context.servers.length === 1 ? "{0} node" : "{0} nodes",
                context.servers.length,
              )}
            </span>
          )}
        </section>
      </aside>
      <main>
        <header className="context-bar">
          <div className="context-leading">
            <nav className="page-breadcrumb" aria-label={t("页面路径", "Breadcrumb")}>
              <span>{t("部署", "Deploy")}</span>
              <ChevronRight size={13} aria-hidden="true" />
              <h1>
                {
                  {
                    overview: t("概览", "Overview"),
                    servers: t("服务器", "Servers"),
                    environments: t("环境与集群", "Environments & clusters"),
                    services: t("服务管理", "Services"),
                    terminal: t("执行与传输", "Run & transfer"),
                    history: t("执行记录", "Run history"),
                  }[page]
                }
              </h1>
            </nav>
          </div>
          <div className="header-actions">
            <Button
              className="secondary"
              aria-label={t("刷新", "Refresh")}
              loading={refreshingView}
              disabled={busy || refreshingView}
              onClick={() => refresh()}
            >
              <RefreshCw size={15} />
            </Button>
            {page === "servers" ? (
              <Button className="primary" onClick={() => openServer()}>
                <Plus size={15} />
                {t("添加服务器", "Add server")}
              </Button>
            ) : page === "environments" ? (
              <Button
                className="primary"
                onClick={() => (catalog.servers.length ? openEnvironment() : openServer())}
              >
                <Plus size={15} />
                {catalog.servers.length
                  ? t("新建环境", "New environment")
                  : t("添加服务器", "Add server")}
              </Button>
            ) : (
              <Button
                className="secondary"
                onClick={dispatch}
                disabled={busy || !context.environment}
              >
                <Send size={14} />
                {t("交给部署工程师", "Ask the deployment agent")}
              </Button>
            )}
          </div>
        </header>
        <div className="page-body" aria-busy={loading}>
          {loading ? (
            <div className="loading" role="status">
              {t("正在加载部署配置…", "Loading deployment configuration…")}
            </div>
          ) : (
            <>
              {page === "overview" && (
                <>
                  <div className="stats">
                    {(
                      [
                        [Server, t("服务器", "Servers"), catalog.servers.length],
                        [
                          Network,
                          t("环境与集群", "Environments & clusters"),
                          catalog.environments.length,
                        ],
                        [Activity, t("执行中", "Running"), running.length],
                        [
                          Check,
                          t("最近成功", "Recent successes"),
                          jobs.filter((j) => j.status === "succeeded").length,
                        ],
                      ] as const
                    ).map(([Icon, label, count]) => (
                      <div className="stat" key={label}>
                        <Icon size={19} />
                        <span>{label}</span>
                        <strong>{count}</strong>
                      </div>
                    ))}
                  </div>
                  <section className="panel">
                    <div className="section-header">
                      <h2>{t("当前部署目标", "Current deployment target")}</h2>
                      {context.environment && (
                        <span className="tag">
                          {stageNames[context.environment.stage] || context.environment.stage}
                        </span>
                      )}
                    </div>
                    {context.environment ? (
                      <>
                        <div className="target-title">
                          <Network size={20} />
                          <h3>{context.environment.name}</h3>
                          <span className="muted">
                            {context.environment.kind === "cluster"
                              ? t("集群", "Cluster")
                              : t("环境", "Environment")}
                          </span>
                        </div>
                        <div className="nodes">
                          {environmentMembers(context.environment, catalog.servers).map((m) => (
                            <div className="node" key={m.serverId}>
                              <Server size={18} />
                              <div>
                                <strong>{m.server?.name}</strong>
                                <small>{serverLabel(m.server)}</small>
                              </div>
                              <span className="tag">{m.role}</span>
                              <Button
                                className="secondary"
                                onClick={() => run("inspect", { serverId: m.serverId })}
                                disabled={busy}
                              >
                                {t("检查", "Inspect")}
                              </Button>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <Empty
                        image={catalog.servers.length ? <Network /> : <Server />}
                        title={
                          catalog.servers.length
                            ? t("选择部署环境", "Choose a deployment environment")
                            : t("连接第一台服务器", "Connect your first server")
                        }
                        description={
                          catalog.servers.length
                            ? t(
                                "在左侧菜单下方选择当前会话的环境。",
                                "Choose an environment for this chat at the bottom of the sidebar.",
                              )
                            : t(
                                "添加 SSH 连接，即可交给部署工程师管理。",
                                "Add an SSH connection to let the deployment agent manage this server.",
                              )
                        }
                      >
                        <Button
                          className="primary"
                          onClick={() =>
                            catalog.servers.length ? setPage("environments") : openServer()
                          }
                        >
                          <Plus size={15} />
                          {catalog.servers.length
                            ? t("创建环境", "Create environment")
                            : t("添加服务器", "Add server")}
                        </Button>
                      </Empty>
                    )}
                  </section>
                  <section className="panel">
                    <div className="section-header">
                      <h2>{t("最近执行", "Recent runs")}</h2>
                      <Button className="link" onClick={() => setPage("history")}>
                        {t("查看全部", "View all")}
                        <ArrowUpRight size={14} />
                      </Button>
                    </div>
                    <JobList
                      compact
                      jobs={jobs.slice(0, 5)}
                      servers={catalog.servers}
                      onSelect={showJob}
                    />
                  </section>
                </>
              )}
              {page === "servers" && (
                <>
                  <div className="search">
                    <Search size={16} />
                    <Input
                      aria-label={t("搜索服务器", "Search servers")}
                      placeholder={t("搜索名称或地址", "Search name or address")}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  {!visibleServers.length ? (
                    <Empty
                      image={query ? <Search /> : <Server />}
                      title={
                        query
                          ? t("没有匹配的服务器", "No matching servers")
                          : t("尚未添加服务器", "No servers yet")
                      }
                    >
                      {!query && (
                        <Button className="primary" onClick={() => openServer()}>
                          <Plus size={15} />
                          {t("添加服务器", "Add server")}
                        </Button>
                      )}
                    </Empty>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("服务器", "Servers")}</th>
                            <th>{t("连接地址", "Address")}</th>
                            <th>{t("系统", "System")}</th>
                            <th>{t("认证", "Authentication")}</th>
                            <th className="right">{t("操作", "Actions")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleServers.map((s) => (
                            <tr key={s.id}>
                              <td>
                                <div className="cell-name">
                                  <Server size={18} />
                                  <strong>{s.name}</strong>
                                </div>
                              </td>
                              <td className="mono">{serverLabel(s)}</td>
                              <td>{s.os === "windows" ? "Windows" : "Linux / macOS"}</td>
                              <td>
                                <span className="tag">
                                  {
                                    {
                                      password: t("密码", "Password"),
                                      key: t("私钥", "Private key"),
                                      agent: "SSH Agent",
                                    }[s.auth]
                                  }
                                </span>
                              </td>
                              <td>
                                <div className="row-actions">
                                  <Button
                                    className="secondary"
                                    onClick={() => run("inspect", { serverId: s.id })}
                                    disabled={busy}
                                  >
                                    {t("连接检查", "Test connection")}
                                  </Button>
                                  <Button
                                    className="icon-button"
                                    aria-label={t("编辑 {0}", "Edit {0}", s.name)}
                                    onClick={() => openServer(s)}
                                  >
                                    <Pencil size={15} />
                                  </Button>
                                  <Button
                                    className="icon-button"
                                    aria-label={t("删除 {0}", "Delete {0}", s.name)}
                                    onClick={() => remove("server", s)}
                                  >
                                    <Trash2 size={15} />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
              {page === "environments" &&
                (catalog.environments.length ? (
                  <div className="environment-grid">
                    {catalog.environments.map((e) => (
                      <section className="panel" key={e.id}>
                        <div className="section-header">
                          <span className="tag">
                            {e.kind === "cluster" ? t("集群", "Cluster") : t("环境", "Environment")}{" "}
                            · {stageNames[e.stage] || e.stage}
                          </span>
                          <div className="row-actions">
                            <Button
                              className="icon-button"
                              aria-label={t("编辑 {0}", "Edit {0}", e.name)}
                              onClick={() => openEnvironment(e)}
                            >
                              <Pencil size={15} />
                            </Button>
                            <Button
                              className="icon-button"
                              aria-label={t("删除 {0}", "Delete {0}", e.name)}
                              onClick={() => remove("environment", e)}
                            >
                              <Trash2 size={15} />
                            </Button>
                          </div>
                        </div>
                        <h2>{e.name}</h2>
                        <div className="nodes">
                          {environmentMembers(e, catalog.servers).map((m) => (
                            <div className="node compact" key={m.serverId}>
                              <Server size={15} />
                              <span>{m.server?.name || t("服务器已移除", "Server removed")}</span>
                              <span className="tag">{m.role}</span>
                            </div>
                          ))}
                        </div>
                        <Button
                          className={
                            context.environment?.id === e.id ? "secondary full" : "primary full"
                          }
                          disabled={busy || !session.sessionId}
                          onClick={() => bind(e.id)}
                        >
                          {context.environment?.id === e.id ? (
                            <>
                              <Check size={15} />
                              {t("当前会话环境", "Current chat environment")}
                            </>
                          ) : (
                            t("用于当前会话", "Use for this chat")
                          )}
                        </Button>
                      </section>
                    ))}
                  </div>
                ) : (
                  <Empty
                    image={<Network />}
                    title={t("创建第一个部署环境", "Create your first deployment environment")}
                    description={
                      catalog.servers.length
                        ? t(
                            "将服务器组织为开发、预发布、生产环境或集群。",
                            "Organize servers into development, staging, or production environments, or create a cluster.",
                          )
                        : t(
                            "先添加服务器，再将它们组织为环境或集群。",
                            "Add servers first, then group them into environments or clusters.",
                          )
                    }
                  >
                    <Button
                      className="primary"
                      onClick={() => (catalog.servers.length ? openEnvironment() : openServer())}
                    >
                      <Plus size={15} />
                      {catalog.servers.length
                        ? t("新建环境", "New environment")
                        : t("添加服务器", "Add server")}
                    </Button>
                  </Empty>
                ))}
              {(page === "services" || page === "terminal") &&
                (!catalog.servers.length ? (
                  <Empty image={<Server />} title={t("尚未添加服务器", "No servers yet")}>
                    <Button className="primary" onClick={() => openServer()}>
                      {t("添加服务器", "Add server")}
                    </Button>
                  </Empty>
                ) : (
                  <>
                    <section className="panel">
                      <div className="operation-target">
                        <Field label={t("目标服务器", "Target server")}>
                          <Select
                            label={t("目标服务器", "Target server")}
                            value={serverId}
                            onValueChange={(v) => {
                              setServerId(v);
                              setManager(
                                catalog.servers.find((s) => s.id === v)?.os === "windows"
                                  ? "windows"
                                  : "systemd",
                              );
                            }}
                            options={catalog.servers.map((s) => ({
                              value: s.id,
                              label: s.name,
                            }))}
                          />
                        </Field>
                        <div className="target-address mono">{serverLabel(currentServer)}</div>
                      </div>
                      {page === "services" ? (
                        <>
                          <div className="form-grid">
                            <Field label={t("服务管理器", "Service manager")}>
                              <Select
                                label={t("服务管理器", "Service manager")}
                                value={manager}
                                onValueChange={setManager}
                                options={
                                  currentServer?.os === "windows"
                                    ? options([
                                        ["windows", t("Windows 服务", "Windows services")],
                                        ["docker", "Docker"],
                                      ])
                                    : options([
                                        ["systemd", "systemd"],
                                        ["docker", "Docker"],
                                        ["launchd", "launchd（macOS）"],
                                      ])
                                }
                              />
                            </Field>
                            <Field label={t("服务或容器名称", "Service or container name")}>
                              <Input
                                value={serviceName}
                                placeholder={t("例如 nginx / my-app", "e.g. nginx or my-app")}
                                onChange={(e) => setServiceName(e.target.value)}
                              />
                            </Field>
                          </div>
                          <div className="operation-buttons">
                            {(
                              [
                                ["list", t("服务列表", "List services"), Activity],
                                ["status", t("查看状态", "Check status"), Search],
                                ["start", t("启动", "Start"), Play],
                                ["stop", t("停止", "Stop"), Square],
                                ["restart", t("重启", "Restart"), RotateCcw],
                                ["logs", t("日志", "Logs"), Terminal],
                              ] as const
                            ).map(([operation, label, Icon]) => (
                              <Button
                                key={operation}
                                className="secondary"
                                disabled={busy || (!serviceName && operation !== "list")}
                                onClick={() =>
                                  run("service", {
                                    serverId,
                                    manager,
                                    operation,
                                    name: serviceName,
                                  })
                                }
                              >
                                <Icon size={14} />
                                {label}
                              </Button>
                            ))}
                          </div>
                        </>
                      ) : (
                        <>
                          <Field
                            label={
                              currentServer?.os === "windows"
                                ? t("PowerShell 脚本", "PowerShell script")
                                : t("Shell 脚本", "Shell script")
                            }
                            wide
                          >
                            <Textarea
                              className="code-editor"
                              value={script}
                              onChange={(e) => setScript(e.target.value)}
                              placeholder={
                                currentServer?.os === "windows"
                                  ? "Get-Service"
                                  : "docker compose up -d\ncurl -fsS http://localhost/health"
                              }
                              rows={8}
                            />
                          </Field>
                          <div className="form-footer">
                            <span className="muted">
                              {t(
                                "使用服务器账号权限执行",
                                "Runs with the server account's permissions",
                              )}
                            </span>
                            <Button
                              className="primary"
                              disabled={busy || !script.trim()}
                              onClick={() => run("exec", { serverId, script })}
                            >
                              <Play size={14} />
                              {t("执行", "Run")}
                            </Button>
                          </div>
                        </>
                      )}
                    </section>
                    {page === "terminal" && (
                      <section className="panel">
                        <div className="section-header">
                          <h2>{t("文件传输", "File transfer")}</h2>
                          <span className="tag">SFTP</span>
                        </div>
                        <div className="form-grid">
                          <Field label={t("方向", "Direction")}>
                            <Select
                              label={t("传输方向", "Transfer direction")}
                              value={direction}
                              onValueChange={setDirection}
                              options={options([
                                ["upload", t("本地 → 服务器", "Local → server")],
                                ["download", t("服务器 → 会话产物", "Server → chat artifacts")],
                              ])}
                            />
                          </Field>
                          <Field label={t("远端绝对路径", "Remote absolute path")}>
                            <Input
                              value={remotePath}
                              onChange={(e) => setRemotePath(e.target.value)}
                              placeholder="/srv/app/release.tar.gz"
                            />
                          </Field>
                          <Field
                            label={
                              direction === "upload"
                                ? t("项目内本地文件路径", "Local path within project")
                                : t("下载文件名", "Download filename")
                            }
                            wide
                          >
                            <Input
                              value={localPath}
                              onChange={(e) => setLocalPath(e.target.value)}
                              placeholder={
                                direction === "upload" ? "dist/release.tar.gz" : "release.tar.gz"
                              }
                            />
                          </Field>
                        </div>
                        <div className="form-footer">
                          <span className="muted">
                            {t("单文件最大 128 MiB", "Up to 128 MiB per file")}
                          </span>
                          <Button
                            className="primary"
                            disabled={busy || !remotePath || !localPath || !session.sessionId}
                            onClick={() =>
                              run("transfer", {
                                serverId,
                                direction,
                                remotePath,
                                ...(direction === "upload"
                                  ? { localPath }
                                  : { filename: localPath }),
                              })
                            }
                          >
                            {direction === "upload" ? (
                              <FolderUp size={15} />
                            ) : (
                              <FolderDown size={15} />
                            )}
                            {t("开始传输", "Start transfer")}
                          </Button>
                        </div>
                      </section>
                    )}
                  </>
                ))}
              {page === "history" && (
                <section className="panel">
                  <JobList jobs={jobs} servers={catalog.servers} onSelect={showJob} />
                </section>
              )}
            </>
          )}
        </div>
      </main>
      {modal && (
        <Modal
          title={
            modal === "server"
              ? draft.id
                ? t("编辑服务器", "Edit server")
                : t("添加服务器", "Add server")
              : draft.id
                ? t("编辑环境", "Edit environment")
                : t("新建环境", "New environment")
          }
          onClose={() => {
            if (!busy) {
              setModal(null);
              setDraft(null);
            }
          }}
        >
          <form onSubmit={save}>
            <div className="form-grid">
              {modal === "server" ? (
                <>
                  {field("name", t("名称", "Name"))}
                  {field("host", t("地址", "Host"))}
                  {field("port", t("SSH 端口", "SSH port"), "number")}
                  {field("username", t("账号", "Username"))}
                  <Field label={t("服务器系统", "Server OS")}>
                    <Select
                      label={t("服务器系统", "Server OS")}
                      value={draft.os}
                      onValueChange={(os) => setDraft({ ...draft, os })}
                      options={options([
                        ["posix", "Linux / macOS / BSD"],
                        ["windows", "Windows（OpenSSH）"],
                      ])}
                    />
                  </Field>
                  <Field label={t("认证方式", "Authentication method")}>
                    <Select
                      label={t("认证方式", "Authentication method")}
                      value={draft.auth}
                      onValueChange={(auth) => setDraft({ ...draft, auth })}
                      options={options([
                        ["password", t("密码", "Password")],
                        ["key", t("SSH 私钥", "SSH private key")],
                        ["agent", t("本机 SSH Agent", "Local SSH agent")],
                      ])}
                    />
                  </Field>
                  {draft.auth === "password" &&
                    field(
                      "password",
                      draft.id
                        ? t("密码（留空保留）", "Password (leave blank to keep current)")
                        : t("密码", "Password"),
                      "password",
                      true,
                    )}
                  {draft.auth === "key" && (
                    <>
                      <Field
                        label={
                          draft.id
                            ? t("SSH 私钥（留空保留）", "Private key (leave blank to keep current)")
                            : t("SSH 私钥", "SSH private key")
                        }
                        wide
                      >
                        <Textarea
                          rows={5}
                          className="mono"
                          value={draft.privateKey}
                          onChange={(e) => setDraft({ ...draft, privateKey: e.target.value })}
                          spellCheck={false}
                        />
                      </Field>
                      {field(
                        "passphrase",
                        t("私钥口令（可选）", "Key passphrase (optional)"),
                        "password",
                        true,
                      )}
                    </>
                  )}
                  <div className="fingerprint wide">
                    <div>
                      <ShieldCheck size={17} />
                      <strong>{t("主机指纹", "Host fingerprint")}</strong>
                      <Button
                        type="button"
                        className="secondary"
                        disabled={busy || !draft.host}
                        onClick={() =>
                          act(async () => {
                            const result = await invoke("fingerprint", {
                              host: draft.host,
                              port: Number(draft.port),
                            });
                            if (
                              await confirmAction(
                                t(
                                  "{0}:{1}\n{2}\n请与服务器提供方的指纹核对。",
                                  "{0}:{1}\n{2}\nVerify this fingerprint with your server provider.",
                                  draft.host,
                                  draft.port,
                                  result.fingerprint,
                                ),
                                {
                                  title: t("信任此 SSH 主机？", "Trust this SSH host?"),
                                  confirmText: t("确认指纹", "Confirm fingerprint"),
                                },
                              )
                            )
                              setDraft({
                                ...draft,
                                fingerprint: result.fingerprint,
                              });
                          })
                        }
                      >
                        {t("获取并确认", "Fetch and verify")}
                      </Button>
                    </div>
                    <code>{draft.fingerprint || t("尚未确认", "Unverified")}</code>
                  </div>
                </>
              ) : (
                <>
                  {field("name", t("环境名称", "Environment name"), "text", true)}
                  <Field label={t("类型", "Type")}>
                    <Select
                      label={t("环境类型", "Environment type")}
                      value={draft.kind}
                      onValueChange={(kind) => setDraft({ ...draft, kind })}
                      options={options([
                        ["environment", t("部署环境", "Deployment environment")],
                        ["cluster", t("服务器集群", "Server cluster")],
                      ])}
                    />
                  </Field>
                  <Field label={t("阶段", "Stage")}>
                    <Select
                      label={t("环境阶段", "Environment stage")}
                      value={draft.stage}
                      onValueChange={(stage) => setDraft({ ...draft, stage })}
                      options={Object.entries(stageNames).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                    />
                  </Field>
                  <div className="wide member-picker">
                    <h3>{t("服务器与节点职责", "Servers and node roles")}</h3>
                    {catalog.servers.map((s) => {
                      const member = draft.members.find((m) => m.serverId === s.id);
                      return (
                        <div className="member-row" key={s.id}>
                          <label>
                            <Checkbox
                              checked={!!member}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  members: e.target.checked
                                    ? [...draft.members, { serverId: s.id, role: "worker" }]
                                    : draft.members.filter((m) => m.serverId !== s.id),
                                })
                              }
                            />
                            <span>
                              {s.name}
                              <small>{serverLabel(s)}</small>
                            </span>
                          </label>
                          {member && (
                            <Input
                              aria-label={t("{0} 节点职责", "Node role for {0}", s.name)}
                              value={member.role}
                              placeholder="control-plane / worker"
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  members: draft.members.map((m) =>
                                    m.serverId === s.id ? { ...m, role: e.target.value } : m,
                                  ),
                                })
                              }
                            />
                          )}
                        </div>
                      );
                    })}
                    {!catalog.servers.length && (
                      <Empty
                        size="compact"
                        image={false}
                        className="secondary-empty"
                        title={t("请先添加服务器", "Add a server first")}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
            <footer>
              <Button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setModal(null)}
              >
                {t("取消", "Cancel")}
              </Button>
              <Button type="submit" className="primary" loading={busy} disabled={busy}>
                {busy ? t("处理中…", "Working…") : t("保存", "Save")}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
      {selectedJob && (
        <Modal title={t("执行详情", "Run details")} onClose={() => setSelectedJob(null)}>
          <div className="job-detail">
            <div className="job-summary">
              <Status job={selectedJob} />
              <strong>{catalog.servers.find((s) => s.id === selectedJob.serverId)?.name}</strong>
              <span className="tag">{selectedJob.action}</span>
            </div>
            <p>{selectedJob.detail}</p>
            <div className="job-meta">
              <span>{t("开始 {0}", "Started {0}", clock(selectedJob.created))}</span>
              <span>{t("退出码 {0}", "Exit code {0}", selectedJob.exitCode ?? "—")}</span>
            </div>
            <pre className="job-output" data-selectable="true">
              {selectedJob.output || t("等待远端输出…", "Waiting for server output…")}
            </pre>
          </div>
          <footer>
            {!terminalStates.has(selectedJob.status) ? (
              <Button
                className="secondary"
                disabled={busy || selectedJob.status === "cancelling"}
                onClick={() =>
                  act(async () => setSelectedJob(await invoke("cancel", { id: selectedJob.id })))
                }
              >
                <Square size={14} />
                {t("取消执行", "Cancel run")}
              </Button>
            ) : (
              <Button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    setSelectedJob(await invoke("retry", { id: selectedJob.id }));
                    await refresh(true);
                  })
                }
              >
                <RotateCcw size={14} />
                {t("重新执行", "Run again")}
              </Button>
            )}
            <Button className="primary" onClick={() => setSelectedJob(null)}>
              {t("关闭", "Close")}
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
function JobList({ jobs, servers, onSelect, compact = false }: any) {
  return jobs.length ? (
    <div className="job-list">
      {jobs.map((j) => (
        <Button className="job-row" key={j.id} onClick={() => onSelect(j)}>
          <span className="job-icon">
            <Terminal size={17} />
          </span>
          <span className="job-title">
            <strong>
              {servers.find((s) => s.id === j.serverId)?.name || t("服务器", "Servers")}
            </strong>
            <small>
              {j.action} · {clock(j.created)}
            </small>
          </span>
          <Status job={j} />
          <ChevronRight size={15} />
        </Button>
      ))}
    </div>
  ) : (
    <Empty
      size={compact ? "compact" : "default"}
      image={compact ? false : <Activity />}
      className={compact ? "secondary-empty" : ""}
      title={t("暂无执行记录", "No runs yet")}
    />
  );
}
createRoot(document.getElementById("root")).render(<App />);
