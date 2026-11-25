import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  Input,
  Textarea,
  Checkbox,
  Empty,
  message,
  confirmAction,
} from "@lumo/ui";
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
  X,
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
} from "./model.js";
const invoke = (action, args = {}) =>
  window.lumo.invoke("deploy." + action, args);
const uid = () =>
  globalThis.crypto?.randomUUID?.() ||
  `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const options = (items) => items.map(([value, label]) => ({ value, label }));
const blankServer = {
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
const clock = (t) => (t ? new Date(t).toLocaleString() : "—");
function Field({ label, children, wide = false }) {
  return (
    <label className={wide ? "field wide" : "field"}>
      <span>{label}</span>
      {children}
    </label>
  );
}
function Modal({ title, children, onClose }) {
  const ref = useRef();
  useEffect(() => {
    ref.current.showModal();
    return () => ref.current?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="deploy-dialog"
    >
      <header>
        <h2>{title}</h2>
        <Button className="icon-button" aria-label="关闭" onClick={onClose}>
          <X size={18} />
        </Button>
      </header>
      {children}
    </dialog>
  );
}
function Status({ job }) {
  return (
    <span className={`status ${job.status}`}>
      <i />
      {statusNames[job.status] || job.status}
    </span>
  );
}
function App() {
  const [catalog, setCatalog] = useState({ servers: [], environments: [] }),
    [context, setContext] = useState({ environment: null, servers: [] }),
    [session, setSession] = useState({}),
    [page, setPage] = useState("overview"),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [modal, setModal] = useState(null),
    [draft, setDraft] = useState(null),
    [jobs, setJobs] = useState([]),
    [selectedJob, setSelectedJob] = useState(null),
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
            previous.map((item) =>
              item.id === j.id ? mergeJob(item, j) : item,
            ),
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
    let live = true, handled = 0, generation = 0;
    const focus = async () => {
      const current = ++generation;
      try {
        const resource = await window.lumo.invoke("resource.read");
        if (!live || current !== generation || !resource || resource.kind !== "deployment" || resource.focusRevision === handled) return;
        const job = await invoke("job", { id: resource.id });
        if (!live || current !== generation) return;
        setPage("history"); setSelectedJob(job); handled = resource.focusRevision;
      } catch (e) { if (live && current === generation) message(e.message || String(e), "error"); }
    };
    void focus();
    const off = window.lumo.on("resource.changed", () => void focus());
    const context = window.lumo.on("context.changed", () => { setSelectedJob(null); void refresh(); });
    return () => { live = false; off(); context(); };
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
      const request = { ...args, commandId: uid() };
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
      message("已保存", "success");
      await refresh();
    });
  };
  const openServer = (s) => {
    setDraft({
      ...blankServer,
      ...s,
      password: "",
      privateKey: "",
      passphrase: "",
    });
    setModal("server");
  };
  const openEnvironment = (e) => {
    setDraft(
      e
        ? structuredClone(e)
        : { name: "", kind: "environment", stage: "development", members: [] },
    );
    setModal("environment");
  };
  const remove = async (kind, item) => {
    if (
      !(await confirmAction("只移除管理配置，不会删除远端服务器或服务。", {
        title: `删除${item.name}？`,
        confirmText: "删除",
        danger: true,
      }))
    )
      return;
    await act(async () => {
      await invoke(kind + "_delete", { id: item.id });
      message("已删除", "success");
      await refresh();
    });
  };
  const bind = (environmentId) =>
    act(async () => {
      const ctx = await invoke("bind", { environmentId });
      setContext(ctx);
      message(environmentId ? "已选择部署环境" : "已解除环境关联", "success");
    });
  const dispatch = async () =>
    act(async () => {
      if (!context.environment) throw Error("请先选择当前会话的部署环境");
      await window.lumo.invoke("composer.write", {
        text: `请以部署工程师身份检查当前所选部署环境「${context.environment.name}」。先用 tools_search 搜索 deploy 并加载部署工具，再通过 deploy_context 核对环境和节点，按任务执行系统检查、部署或集群编排；使用 deploy_job 查询真实结果，完成后核对服务健康并给出部署记录。不要索要或输出连接凭据。`,
      });
      message("已添加到会话草稿", "success");
    });
  const visibleServers = catalog.servers.filter((s) =>
    [s.name, s.host, s.username].some((v) =>
      v.toLowerCase().includes(query.toLowerCase()),
    ),
  );
  const running = jobs.filter((j) => !terminalStates.has(j.status));
  const currentServer = catalog.servers.find((s) => s.id === serverId);
  useEffect(() => {
    if (currentServer)
      setManager(currentServer.os === "windows" ? "windows" : "systemd");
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
          <strong>部署空间</strong>
        </div>
        <nav>
          {[
            ["overview", "概览", LayoutDashboard],
            ["servers", "服务器", Server],
            ["environments", "环境与集群", Network],
            ["services", "服务管理", Settings2],
            ["terminal", "执行与传输", Terminal],
            ["history", "执行记录", Activity],
          ].map(([id, label, Icon]) => (
            <Button
              key={id}
              className={page === id ? "nav-item active" : "nav-item"}
              onClick={() => {
                setPage(id);
                setQuery("");
              }}
            >
              <Icon size={17} />
              <span>{label}</span>
              {id === "history" && running.length > 0 && (
                <b>{running.length}</b>
              )}
            </Button>
          ))}
        </nav>
        <section className="nav-environment" aria-label="会话部署环境">
          <Select
            label="当前会话部署环境"
            value={context.environment?.id || ""}
            disabled={busy || !session.sessionId}
            onValueChange={bind}
            options={[
              { value: "", label: "选择环境" },
              ...catalog.environments.map((e) => ({
                value: e.id,
                label: `${e.name} · ${stageNames[e.stage] || e.stage}`,
              })),
            ]}
          />
          {context.environment && (
            <span className="muted">{context.servers.length} 个节点</span>
          )}
        </section>
      </aside>
      <main>
        <header className="context-bar">
          <div className="context-leading">
            <nav className="page-breadcrumb" aria-label="页面路径">
              <span>部署</span>
              <ChevronRight size={13} aria-hidden="true" />
              <h1>
                {{
                  overview: "概览",
                  servers: "服务器",
                  environments: "环境与集群",
                  services: "服务管理",
                  terminal: "执行与传输",
                  history: "执行记录",
                }[page]}
              </h1>
            </nav>
          </div>
          <div className="header-actions">
            <Button
              className="secondary"
              aria-label="刷新"
              disabled={busy}
              onClick={() => refresh()}
            >
              <RefreshCw size={15} />
            </Button>
            {page === "servers" ? (
              <Button className="primary" onClick={() => openServer()}>
                <Plus size={15} />
                添加服务器
              </Button>
            ) : page === "environments" ? (
              <Button className="primary" onClick={() => openEnvironment()}>
                <Plus size={15} />
                新建环境
              </Button>
            ) : (
              <Button
                className="secondary"
                onClick={dispatch}
                disabled={busy || !context.environment}
              >
                <Send size={14} />
                交给部署工程师
              </Button>
            )}
          </div>
        </header>
        <div className="page-body" aria-busy={loading}>
          {loading ? (
            <div className="loading" role="status">
              正在加载部署配置…
            </div>
          ) : (
            <>
              {page === "overview" && (
                <>
                  <div className="stats">
                    {[
                      [Server, "服务器", catalog.servers.length],
                      [Network, "环境与集群", catalog.environments.length],
                      [Activity, "执行中", running.length],
                      [
                        Check,
                        "最近成功",
                        jobs.filter((j) => j.status === "succeeded").length,
                      ],
                    ].map(([Icon, label, count]) => (
                      <div className="stat" key={label}>
                        <Icon size={19} />
                        <span>{label}</span>
                        <strong>{count}</strong>
                      </div>
                    ))}
                  </div>
                  <section className="panel">
                    <div className="section-header">
                      <h2>当前部署目标</h2>
                      {context.environment && (
                        <span className="tag">
                          {stageNames[context.environment.stage] ||
                            context.environment.stage}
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
                              ? "集群"
                              : "环境"}
                          </span>
                        </div>
                        <div className="nodes">
                          {environmentMembers(
                            context.environment,
                            catalog.servers,
                          ).map((m) => (
                            <div className="node" key={m.serverId}>
                              <Server size={18} />
                              <div>
                                <strong>{m.server?.name}</strong>
                                <small>{serverLabel(m.server)}</small>
                              </div>
                              <span className="tag">{m.role}</span>
                              <Button
                                className="secondary"
                                onClick={() =>
                                  run("inspect", { serverId: m.serverId })
                                }
                                disabled={busy}
                              >
                                检查
                              </Button>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <Empty
                        title={
                          catalog.servers.length
                            ? "选择部署环境"
                            : "连接第一台服务器"
                        }
                        description={
                          catalog.servers.length
                            ? "在左侧菜单下方选择当前会话的环境。"
                            : "添加 SSH 连接，即可交给部署工程师管理。"
                        }
                      >
                        <Button
                          className="primary"
                          onClick={() =>
                            catalog.servers.length
                              ? setPage("environments")
                              : openServer()
                          }
                        >
                          <Plus size={15} />
                          {catalog.servers.length ? "创建环境" : "添加服务器"}
                        </Button>
                      </Empty>
                    )}
                  </section>
                  <section className="panel">
                    <div className="section-header">
                      <h2>最近执行</h2>
                      <Button
                        className="link"
                        onClick={() => setPage("history")}
                      >
                        查看全部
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
                      aria-label="搜索服务器"
                      placeholder="搜索名称或地址"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  {!visibleServers.length ? (
                    <Empty
                      title={query ? "没有匹配的服务器" : "尚未添加服务器"}
                    >
                      {!query && (
                        <Button
                          className="primary"
                          onClick={() => openServer()}
                        >
                          <Plus size={15} />
                          添加服务器
                        </Button>
                      )}
                    </Empty>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>服务器</th>
                            <th>连接地址</th>
                            <th>系统</th>
                            <th>认证</th>
                            <th className="right">操作</th>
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
                              <td>
                                {s.os === "windows"
                                  ? "Windows"
                                  : "Linux / macOS"}
                              </td>
                              <td>
                                <span className="tag">
                                  {
                                    {
                                      password: "密码",
                                      key: "私钥",
                                      agent: "SSH Agent",
                                    }[s.auth]
                                  }
                                </span>
                              </td>
                              <td>
                                <div className="row-actions">
                                  <Button
                                    className="secondary"
                                    onClick={() =>
                                      run("inspect", { serverId: s.id })
                                    }
                                    disabled={busy}
                                  >
                                    连接检查
                                  </Button>
                                  <Button
                                    className="icon-button"
                                    aria-label={`编辑 ${s.name}`}
                                    onClick={() => openServer(s)}
                                  >
                                    <Pencil size={15} />
                                  </Button>
                                  <Button
                                    className="icon-button"
                                    aria-label={`删除 ${s.name}`}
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
                            {e.kind === "cluster" ? "集群" : "环境"} ·{" "}
                            {stageNames[e.stage] || e.stage}
                          </span>
                          <div className="row-actions">
                            <Button
                              className="icon-button"
                              aria-label={`编辑 ${e.name}`}
                              onClick={() => openEnvironment(e)}
                            >
                              <Pencil size={15} />
                            </Button>
                            <Button
                              className="icon-button"
                              aria-label={`删除 ${e.name}`}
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
                              <span>{m.server?.name || "服务器已移除"}</span>
                              <span className="tag">{m.role}</span>
                            </div>
                          ))}
                        </div>
                        <Button
                          className={
                            context.environment?.id === e.id
                              ? "secondary full"
                              : "primary full"
                          }
                          disabled={busy || !session.sessionId}
                          onClick={() => bind(e.id)}
                        >
                          {context.environment?.id === e.id ? (
                            <>
                              <Check size={15} />
                              当前会话环境
                            </>
                          ) : (
                            "用于当前会话"
                          )}
                        </Button>
                      </section>
                    ))}
                  </div>
                ) : (
                  <Empty
                    title="创建第一个部署环境"
                    description="将服务器组织为开发、预发布、生产环境或集群。"
                  >
                    <Button
                      className="primary"
                      onClick={() => openEnvironment()}
                      disabled={!catalog.servers.length}
                    >
                      <Plus size={15} />
                      新建环境
                    </Button>
                  </Empty>
                ))}
              {(page === "services" || page === "terminal") &&
                (!catalog.servers.length ? (
                  <Empty title="尚未添加服务器">
                    <Button className="primary" onClick={() => openServer()}>
                      添加服务器
                    </Button>
                  </Empty>
                ) : (
                  <>
                    <section className="panel">
                      <div className="operation-target">
                        <Field label="目标服务器">
                          <Select
                            label="目标服务器"
                            value={serverId}
                            onValueChange={(v) => {
                              setServerId(v);
                              setManager(
                                catalog.servers.find((s) => s.id === v)?.os ===
                                  "windows"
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
                        <div className="target-address mono">
                          {serverLabel(currentServer)}
                        </div>
                      </div>
                      {page === "services" ? (
                        <>
                          <div className="form-grid">
                            <Field label="服务管理器">
                              <Select
                                label="服务管理器"
                                value={manager}
                                onValueChange={setManager}
                                options={
                                  currentServer?.os === "windows"
                                    ? options([
                                        ["windows", "Windows 服务"],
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
                            <Field label="服务或容器名称">
                              <Input
                                value={serviceName}
                                placeholder="例如 nginx / my-app"
                                onChange={(e) => setServiceName(e.target.value)}
                              />
                            </Field>
                          </div>
                          <div className="operation-buttons">
                            {[
                              ["list", "服务列表", Activity],
                              ["status", "查看状态", Search],
                              ["start", "启动", Play],
                              ["stop", "停止", Square],
                              ["restart", "重启", RotateCcw],
                              ["logs", "日志", Terminal],
                            ].map(([operation, label, Icon]) => (
                              <Button
                                key={operation}
                                className="secondary"
                                disabled={
                                  busy || (!serviceName && operation !== "list")
                                }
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
                                ? "PowerShell 脚本"
                                : "Shell 脚本"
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
                              使用服务器账号权限执行
                            </span>
                            <Button
                              className="primary"
                              disabled={busy || !script.trim()}
                              onClick={() => run("exec", { serverId, script })}
                            >
                              <Play size={14} />
                              执行
                            </Button>
                          </div>
                        </>
                      )}
                    </section>
                    {page === "terminal" && (
                      <section className="panel">
                        <div className="section-header">
                          <h2>文件传输</h2>
                          <span className="tag">SFTP</span>
                        </div>
                        <div className="form-grid">
                          <Field label="方向">
                            <Select
                              label="传输方向"
                              value={direction}
                              onValueChange={setDirection}
                              options={options([
                                ["upload", "本地 → 服务器"],
                                ["download", "服务器 → 会话产物"],
                              ])}
                            />
                          </Field>
                          <Field label="远端绝对路径">
                            <Input
                              value={remotePath}
                              onChange={(e) => setRemotePath(e.target.value)}
                              placeholder="/srv/app/release.tar.gz"
                            />
                          </Field>
                          <Field
                            label={
                              direction === "upload"
                                ? "项目内本地文件路径"
                                : "下载文件名"
                            }
                            wide
                          >
                            <Input
                              value={localPath}
                              onChange={(e) => setLocalPath(e.target.value)}
                              placeholder={
                                direction === "upload"
                                  ? "dist/release.tar.gz"
                                  : "release.tar.gz"
                              }
                            />
                          </Field>
                        </div>
                        <div className="form-footer">
                          <span className="muted">单文件最大 128 MiB</span>
                          <Button
                            className="primary"
                            disabled={
                              busy ||
                              !remotePath ||
                              !localPath ||
                              !session.sessionId
                            }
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
                            开始传输
                          </Button>
                        </div>
                      </section>
                    )}
                  </>
                ))}
              {page === "history" && (
                <section className="panel">
                  <JobList
                    jobs={jobs}
                    servers={catalog.servers}
                    onSelect={showJob}
                  />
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
                ? "编辑服务器"
                : "添加服务器"
              : draft.id
                ? "编辑环境"
                : "新建环境"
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
                  {field("name", "名称")}
                  {field("host", "地址")}
                  {field("port", "SSH 端口", "number")}
                  {field("username", "账号")}
                  <Field label="服务器系统">
                    <Select
                      label="服务器系统"
                      value={draft.os}
                      onValueChange={(os) => setDraft({ ...draft, os })}
                      options={options([
                        ["posix", "Linux / macOS / BSD"],
                        ["windows", "Windows（OpenSSH）"],
                      ])}
                    />
                  </Field>
                  <Field label="认证方式">
                    <Select
                      label="认证方式"
                      value={draft.auth}
                      onValueChange={(auth) => setDraft({ ...draft, auth })}
                      options={options([
                        ["password", "密码"],
                        ["key", "SSH 私钥"],
                        ["agent", "本机 SSH Agent"],
                      ])}
                    />
                  </Field>
                  {draft.auth === "password" &&
                    field(
                      "password",
                      draft.id ? "密码（留空保留）" : "密码",
                      "password",
                      true,
                    )}
                  {draft.auth === "key" && (
                    <>
                      <Field
                        label={draft.id ? "SSH 私钥（留空保留）" : "SSH 私钥"}
                        wide
                      >
                        <Textarea
                          rows={5}
                          className="mono"
                          value={draft.privateKey}
                          onChange={(e) =>
                            setDraft({ ...draft, privateKey: e.target.value })
                          }
                          spellCheck={false}
                        />
                      </Field>
                      {field(
                        "passphrase",
                        "私钥口令（可选）",
                        "password",
                        true,
                      )}
                    </>
                  )}
                  <div className="fingerprint wide">
                    <div>
                      <ShieldCheck size={17} />
                      <strong>主机指纹</strong>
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
                                `${draft.host}:${draft.port}\n${result.fingerprint}\n请与服务器提供方的指纹核对。`,
                                {
                                  title: "信任此 SSH 主机？",
                                  confirmText: "确认指纹",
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
                        获取并确认
                      </Button>
                    </div>
                    <code>{draft.fingerprint || "尚未确认"}</code>
                  </div>
                </>
              ) : (
                <>
                  {field("name", "环境名称", "text", true)}
                  <Field label="类型">
                    <Select
                      label="环境类型"
                      value={draft.kind}
                      onValueChange={(kind) => setDraft({ ...draft, kind })}
                      options={options([
                        ["environment", "部署环境"],
                        ["cluster", "服务器集群"],
                      ])}
                    />
                  </Field>
                  <Field label="阶段">
                    <Select
                      label="环境阶段"
                      value={draft.stage}
                      onValueChange={(stage) => setDraft({ ...draft, stage })}
                      options={Object.entries(stageNames).map(
                        ([value, label]) => ({ value, label }),
                      )}
                    />
                  </Field>
                  <div className="wide member-picker">
                    <h3>服务器与节点职责</h3>
                    {catalog.servers.map((s) => {
                      const member = draft.members.find(
                        (m) => m.serverId === s.id,
                      );
                      return (
                        <div className="member-row" key={s.id}>
                          <label>
                            <Checkbox
                              checked={!!member}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  members: e.target.checked
                                    ? [
                                        ...draft.members,
                                        { serverId: s.id, role: "worker" },
                                      ]
                                    : draft.members.filter(
                                        (m) => m.serverId !== s.id,
                                      ),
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
                              aria-label={`${s.name} 节点职责`}
                              value={member.role}
                              placeholder="control-plane / worker"
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  members: draft.members.map((m) =>
                                    m.serverId === s.id
                                      ? { ...m, role: e.target.value }
                                      : m,
                                  ),
                                })
                              }
                            />
                          )}
                        </div>
                      );
                    })}
                    {!catalog.servers.length && (
                      <Empty size="compact" image={false} className="secondary-empty" title="请先添加服务器" />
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
                取消
              </Button>
              <Button type="submit" className="primary" disabled={busy}>
                {busy ? "处理中…" : "保存"}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
      {selectedJob && (
        <Modal title="执行详情" onClose={() => setSelectedJob(null)}>
          <div className="job-detail">
            <div className="job-summary">
              <Status job={selectedJob} />
              <strong>
                {
                  catalog.servers.find((s) => s.id === selectedJob.serverId)
                    ?.name
                }
              </strong>
              <span className="tag">{selectedJob.action}</span>
            </div>
            <p>{selectedJob.detail}</p>
            <div className="job-meta">
              <span>开始 {clock(selectedJob.created)}</span>
              <span>退出码 {selectedJob.exitCode ?? "—"}</span>
            </div>
            <pre className="job-output" data-selectable="true">
              {selectedJob.output || "等待远端输出…"}
            </pre>
          </div>
          <footer>
            {!terminalStates.has(selectedJob.status) ? (
              <Button
                className="secondary"
                disabled={busy || selectedJob.status === "cancelling"}
                onClick={() =>
                  act(async () =>
                    setSelectedJob(
                      await invoke("cancel", { id: selectedJob.id }),
                    ),
                  )
                }
              >
                <Square size={14} />
                取消执行
              </Button>
            ) : (
              <Button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    setSelectedJob(
                      await invoke("retry", { id: selectedJob.id }),
                    );
                    await refresh(true);
                  })
                }
              >
                <RotateCcw size={14} />
                重新执行
              </Button>
            )}
            <Button className="primary" onClick={() => setSelectedJob(null)}>
              关闭
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
function JobList({ jobs, servers, onSelect, compact = false }) {
  return jobs.length ? (
    <div className="job-list">
      {jobs.map((j) => (
        <Button className="job-row" key={j.id} onClick={() => onSelect(j)}>
          <span className="job-icon">
            <Terminal size={17} />
          </span>
          <span className="job-title">
            <strong>
              {servers.find((s) => s.id === j.serverId)?.name || "服务器"}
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
      image={compact ? false : undefined}
      className={compact ? "secondary-empty" : ""}
      title="暂无执行记录"
    />
  );
}
createRoot(document.getElementById("root")).render(<App />);
