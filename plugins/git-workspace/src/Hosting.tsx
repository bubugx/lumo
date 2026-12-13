import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { ToolIconButton } from "@lumo/ui/tooltip";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  ExternalLink,
  Eye,
  EyeOff,
  GitPullRequest,
  Link2,
  Loader2,
  RefreshCw,
  Settings2,
  Unlink,
} from "lucide-react";
import { Modal } from "./Modal";
import { checkState, mergeBlockReason } from "./review.ts";
import { Select } from "@lumo/ui/select";
import {
  ManagementSearch,
  matchesSearch,
  errorText,
  openWorkspaceBrowser,
} from "./hosting-controls";
import { SplitHandle } from "./SplitHandle.tsx";
import { Patch } from "./patch.tsx";
import { ForgeWriteDialog, ForgeWriteHistory } from "./ForgeWriteDialog";
import {
  forgeClient,
  forgeHosts,
  forgeNames,
  forgeHost,
  forgeTokenUrl,
  forgeRepository,
  forgeState,
  type ForgeConnection,
  type ForgeProvider,
  type ForgePage,
  type ForgeRequest,
  type ForgeCheck,
  type ForgeComment,
  type ForgeFile,
  type ForgeWriteReceipt,
  type ForgeWriteAction,
  type ForgeLink,
} from "./forge";

// Scope async work to the exact repository/request. Late responses from an old
// selection cannot repaint the new selection, including on component unmount.
function usePage<T>(load: (page: number) => Promise<ForgePage<T>>, identity: string) {
  const [result, setResult] = useState<{
    items: T[];
    page: number;
    hasNext: boolean;
    busy: boolean;
    error: string;
  }>({ items: [], page: 0, hasNext: false, busy: false, error: "" });
  const loader = useRef(load);
  loader.current = load;
  const generation = useRef(0),
    running = useRef(false),
    attempt = useRef(1);
  async function fetchPage(page: number, version = generation.current) {
    if (running.current || !identity) return;
    attempt.current = page;
    running.current = true;
    setResult((previous) => ({ ...previous, busy: true, error: "" }));
    try {
      const next = await loader.current(page);
      if (version !== generation.current) return;
      setResult((previous) => ({
        ...next,
        items: page === 1 ? next.items : [...previous.items, ...next.items],
        busy: false,
        error: "",
      }));
    } catch (error) {
      if (version === generation.current)
        setResult((previous) => ({
          ...previous,
          busy: false,
          error: errorText(error),
        }));
    } finally {
      if (version === generation.current) running.current = false;
    }
  }
  useEffect(() => {
    const version = ++generation.current;
    running.current = false;
    setResult({ items: [], page: 0, hasNext: false, busy: false, error: "" });
    if (identity) void fetchPage(1, version);
    return () => {
      ++generation.current;
      running.current = false;
    };
  }, [identity]);
  return {
    ...result,
    retry: () => void fetchPage(attempt.current),
    more: () => void fetchPage(result.page + 1),
    reload: () => void fetchPage(1),
  };
}
function PageFeedback({
  page,
  retry = page.retry,
  extra,
}: {
  page: ReturnType<typeof usePage<unknown>>;
  retry?: () => void;
  extra?: React.ReactNode;
}) {
  return (
    <>
      {page.error && (
        <div className="forge-error" role="alert">
          <CircleAlert size={15} aria-hidden="true" />
          <div className="forge-error-copy">
            <MessageFeedback>{page.error}</MessageFeedback>
            <p>暂时无法更新列表，请重试。</p>
            <div className="forge-error-actions">
              <UiButton className="text-button" onClick={retry}>
                重试
              </UiButton>
              {extra}
            </div>
          </div>
        </div>
      )}
      {page.busy && (
        <div className="forge-loading" role="status">
          <Loader2 size={16} className="spin" aria-hidden="true" />
          正在加载
        </div>
      )}
      {page.hasNext && !page.busy && !page.error && (
        <UiButton className="secondary forge-more" onClick={page.more}>
          加载更多
        </UiButton>
      )}
    </>
  );
}
function ConnectionForm({
  provider,
  host,
  custom = false,
  onClose,
  onChange,
  connection,
  onDisconnect,
}: {
  provider: ForgeProvider;
  host: string;
  custom?: boolean;
  onClose: () => void;
  onChange: (value: ForgeConnection) => void;
  connection?: ForgeConnection;
  onDisconnect?: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [kind, setKind] = useState(provider);
  const [address, setAddress] = useState(host);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(custom);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <Modal
      title={custom ? "添加自建托管服务" : `${forgeNames[provider]} 托管账号`}
      onClose={onClose}
    >
      {!manual ? (
        <div className="forge-connect-form">
          {connection?.connected && (
            <p className="forge-account-signed-in">
              <Check size={16} />
              {connection.account} · {connection.source === "system" ? "本机登录" : "已保存账号"}
            </p>
          )}
          <p>
            插件会使用 Git 凭据管理器中的 HTTPS 凭据
            {provider === "github" ? "或 GitHub CLI 的已有登录" : ""}。
          </p>
          {provider === "github" && !connection?.connected && (
            <p>
              也可以运行 <code>gh auth login</code> 通过浏览器授权，完成后返回托管页重试。
            </p>
          )}
          <div className="forge-account-options">
            {connection?.source === "saved" && onDisconnect && (
              <UiButton
                className="text-button"
                onClick={() => {
                  void onDisconnect();
                  onClose();
                }}
              >
                移除已保存账号
              </UiButton>
            )}
            <UiButton className="text-button" onClick={() => setManual(true)}>
              手动使用访问令牌
            </UiButton>
          </div>
          <div className="modal-actions">
            <UiButton className="secondary" onClick={onClose}>
              关闭
            </UiButton>
          </div>
        </div>
      ) : (
        <form
          className="forge-connect-form"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            void Promise.resolve()
              .then(() => forgeClient.connect(kind, token, forgeHost(address)))
              .then((connection) => {
                onChange(connection);
                if (alive.current) {
                  setToken("");
                  onClose();
                }
              })
              .catch((e) => {
                if (alive.current) setError(errorText(e));
              })
              .finally(() => {
                if (alive.current) setBusy(false);
              });
          }}
        >
          <p>
            读取公开仓库或复用本机已有登录即可查看。需要手动连接时，可以填写个人访问令牌。
            {kind === "github"
              ? "细粒度令牌的读取需允许 Pull requests、Contents 和 Checks；提交需 Pull requests 写权限，合并还需 Contents 写权限。"
              : kind === "gitee"
                ? "读取仓库需 projects 权限；创建请求和评论需 pull_requests 权限。"
                : "只读令牌使用 read_api；创建、评论、审批和合并需 api 权限及项目对应资格。"}
            令牌只保存在本机，不加入会话内容。
          </p>
          {custom && (
            <>
              <label>
                接口类型
                <Select
                  label="自建服务接口类型"
                  value={kind}
                  onValueChange={(value) => setKind(value as ForgeProvider)}
                  options={Object.entries(forgeNames).map(([value, label]) => ({
                    value,
                    label,
                  }))}
                />
              </label>
              <label>
                服务地址
                <UiInput
                  aria-label="自建服务地址"
                  required
                  placeholder="https://git.example.com"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  disabled={busy}
                />
              </label>
              <p className="forge-muted">
                支持兼容所选接口的自建服务。当前按域名根路径连接；令牌只发送至该服务。
              </p>
            </>
          )}
          <UiButton
            type="button"
            className="text-button"
            onClick={() => {
              try {
                void window.lumo
                  .invoke("git.forge.open", {
                    url: forgeTokenUrl(kind, address),
                  })
                  .catch((e) => setError(errorText(e)));
              } catch (e) {
                setError(errorText(e));
              }
            }}
          >
            <ExternalLink size={14} />
            获取访问令牌
          </UiButton>
          <label htmlFor="forge-token">访问令牌</label>
          <div className="forge-token-input">
            <UiInput
              id="forge-token"
              autoFocus
              type={visible ? "text" : "password"}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
            <UiButton
              type="button"
              className="icon-button"
              aria-label={visible ? "隐藏访问令牌" : "显示访问令牌"}
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </UiButton>
          </div>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="modal-actions">
            <UiButton type="button" className="secondary" onClick={onClose}>
              取消
            </UiButton>
            <UiButton className="primary" disabled={busy || !token.trim()}>
              {busy && <Loader2 size={15} className="spin" />}验证并保存
            </UiButton>
          </div>
        </form>
      )}
    </Modal>
  );
}
type LocalNavigation = {
  onBranch?: (ref: string) => void;
  onGraph?: (target: string, sha?: string) => void;
  localRefs?: { ref: string; name: string; sha: string }[];
};

export function Hosting({
  sessionId,
  remote,
  sourceBranch,
  onBranch,
  onGraph,
  localRefs = [],
}: { sessionId?: string; remote?: string; sourceBranch?: string } & LocalNavigation) {
  const [link, setLink] = useState<ForgeLink>();
  const [ready, setReady] = useState(false);
  const [linkError, setLinkError] = useState("");
  useEffect(() => {
    let active = true;
    void window.lumo
      .invoke("git.forge.association", { expectedSession: sessionId ?? "" })
      .then((value) => {
        if (active) setLink(value || undefined);
      })
      .catch((error) => {
        if (active) setLinkError(errorText(error));
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [sessionId]);
  if (!ready) return <p role="status">正在打开托管仓库…</p>;
  return (
    <ForgeWorkbench
      key={JSON.stringify([sessionId, remote])}
      sessionId={sessionId}
      initialLink={link}
      remote={remote}
      linkError={linkError}
      sourceBranch={sourceBranch}
      onBranch={onBranch}
      onGraph={onGraph}
      localRefs={localRefs}
    />
  );
}

function ForgeWorkbench({
  sessionId,
  initialLink,
  remote,
  linkError,
  sourceBranch,
  onBranch,
  onGraph,
  localRefs = [],
}: {
  sessionId?: string;
  initialLink?: ForgeLink;
  remote?: string;
  linkError: string;
  sourceBranch?: string;
} & LocalNavigation) {
  const visible = true;
  const [link, setLink] = useState(initialLink);
  const initialRepository = (sourceBranch ? remote : initialLink?.repositoryUrl || remote) || "";
  const providerFor = initialRepository.includes("gitlab.com")
    ? "gitlab"
    : initialRepository.includes("gitee.com")
      ? "gitee"
      : "github";
  const [provider, setProvider] = useState<ForgeProvider>(providerFor);
  const [host, setHost] = useState<string>(forgeHosts[provider]);
  const [services, setServices] = useState<ForgeConnection[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  useEffect(() => {
    let current = true;
    void forgeClient
      .connections()
      .then((values) => {
        if (!current) return;
        setServices(values);
        const repository = initialRepository;
        if (repository) {
          const saved = values.find((value) => {
            try {
              return new URL(repository).host === value.host;
            } catch {
              return false;
            }
          });
          if (saved) {
            setProvider(saved.provider);
            setHost(saved.host);
          }
        }
      })
      .catch((e) => {
        if (current) setConnectionError(errorText(e));
      });
    return () => {
      current = false;
    };
  }, []);
  const [connection, setConnection] = useState<ForgeConnection>();
  const [statusLoading, setStatusLoading] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [statusRevision, setStatusRevision] = useState(0);
  const [input, setInput] = useState(initialRepository);
  const detectedRepository = () => {
    try {
      return forgeRepository(initialRepository, provider, host);
    } catch {
      return "";
    }
  };
  const [target, setTarget] = useState(detectedRepository);
  const [editingRepository, setEditingRepository] = useState(!target);
  const [filter, setFilter] = useState("open");
  const [query, setQuery] = useState(sourceBranch ?? "");
  const [selected, setSelected] = useState<ForgeRequest>();
  const [validation, setValidation] = useState("");
  const [creating, setCreating] = useState(false);
  const [writeRevision, setWriteRevision] = useState(0);
  const accountGeneration = useRef(0);
  const connectionVersion = accountGeneration.current;
  useEffect(() => {
    setCreating(false);
  }, [target, connection?.identity]);
  useEffect(() => {
    const repo = detectedRepository();
    setTarget(repo);
    setInput(repo || initialRepository);
    setEditingRepository(!repo);
    setSelected(undefined);
    setAccountOpen(false);
    setValidation("");
  }, [provider, host]);
  useEffect(() => {
    const version = ++accountGeneration.current;
    setStatusLoading(true);
    setConnection(undefined);
    setConnectionError("");
    setDisconnecting(false);
    let repositoryUrl;
    try {
      if (target) repositoryUrl = forgeRepository(target, provider, host);
    } catch {
      /* provider is changing */
    }
    void forgeClient
      .status(provider, host, repositoryUrl)
      .then((result) => {
        if (version === accountGeneration.current) setConnection(result);
      })
      .catch((error) => {
        if (version === accountGeneration.current) setConnectionError(errorText(error));
      })
      .finally(() => {
        if (version === accountGeneration.current) setStatusLoading(false);
      });
    return () => {
      ++accountGeneration.current;
    };
  }, [provider, host, target, statusRevision]);
  const requests = usePage(
    (page) => forgeClient.requests(target, filter, page),
    target ? `${provider}:${target}:${filter}` : "",
  );
  const filtered = requests.items.filter((item) =>
    matchesSearch(query, item.title, item.author, item.sourceBranch, String(item.number)),
  );
  const load = () => {
    try {
      const url = forgeRepository(input, provider, host);
      setValidation("");
      setSelected(undefined);
      setEditingRepository(false);
      if (target === url) {
        setStatusRevision((value) => value + 1);
        requests.reload();
      } else setTarget(url);
    } catch (error) {
      setValidation(errorText(error));
    }
  };
  const disconnect = async () => {
    const version = accountGeneration.current;
    setDisconnecting(true);
    setConnectionError("");
    try {
      await forgeClient.disconnect(provider, host);
      if (version === accountGeneration.current) {
        setSelected(undefined);
        setServices((previous) =>
          previous.filter((value) => value.host !== host || value.provider !== provider),
        );
        if (host !== forgeHosts[provider]) setHost(forgeHosts[provider]);
        else {
          setStatusRevision((value) => value + 1);
          requests.reload();
        }
      }
    } catch (error) {
      if (version === accountGeneration.current) setConnectionError(errorText(error));
    } finally {
      if (version === accountGeneration.current) setDisconnecting(false);
    }
  };
  return (
    <section className="forge-workbench" aria-label="远程合并请求">
      {linkError && <MessageFeedback>{linkError}</MessageFeedback>}
      <header className="forge-heading">
        <div className="forge-heading-copy">
          <GitPullRequest size={17} aria-hidden="true" />
          <h2>远程合并请求</h2>
        </div>
        <div className="forge-account-row">
          <Select
            label="代码托管服务"
            value={provider + ":" + host}
            options={[
              ...Object.entries(forgeNames).map(([value, label]) => ({
                value: value + ":" + forgeHosts[value as ForgeProvider],
                label,
              })),
              ...services
                .filter((service) => service.host !== forgeHosts[service.provider])
                .map((service) => ({
                  value: service.provider + ":" + service.host,
                  label: service.host,
                })),
              { value: "custom", label: "添加自建服务…" },
            ]}
            onValueChange={(value) => {
              if (value === "custom") {
                setCustomOpen(true);
                return;
              }
              const index = value.indexOf(":");
              setProvider(value.slice(0, index) as ForgeProvider);
              setHost(value.slice(index + 1));
            }}
          />
          <ToolIconButton
            className="icon-button"
            tooltip="账号连接"
            disabled={disconnecting}
            onClick={() => setAccountOpen(true)}
          >
            <Settings2 size={16} />
          </ToolIconButton>
        </div>
      </header>
      <div className="forge-repository-bar">
        <div className="forge-repository-copy">
          {target && <span title={target}>{new URL(target).pathname.slice(1)}</span>}
          <span className="forge-account-state" role="status">
            {statusLoading ? (
              "正在检查本机登录"
            ) : connection?.connected ? (
              <>
                <Check size={13} aria-hidden="true" />
                <span>
                  {connection.account} ·{" "}
                  {connection.source === "system" ? "本机登录" : "已保存账号"}
                </span>
              </>
            ) : connectionError ? (
              "登录不可用"
            ) : (
              "公开访问"
            )}
          </span>
        </div>
        {target && !editingRepository && (
          <UiButton className="text-button" onClick={() => setEditingRepository(true)}>
            更换仓库
          </UiButton>
        )}
      </div>
      {connectionError && <MessageFeedback>{connectionError}</MessageFeedback>}
      {editingRepository && (
        <form
          className="forge-repo-form"
          onSubmit={(event) => {
            event.preventDefault();
            load();
          }}
        >
          <label htmlFor={`forge-repo-${sessionId || "settings"}`}>仓库地址</label>
          <div>
            <UiInput
              id={`forge-repo-${sessionId || "settings"}`}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={`https://${host}/组织/仓库`}
              aria-invalid={!!validation}
              aria-describedby={validation ? "forge-repo-error" : undefined}
            />
            <UiButton className="secondary" disabled={requests.busy || !input.trim()}>
              <RefreshCw
                size={14}
                className={requests.busy ? "spin" : undefined}
                aria-hidden="true"
              />
              加载
            </UiButton>
            {target && (
              <UiButton
                type="button"
                className="text-button"
                onClick={() => {
                  setInput(target);
                  setValidation("");
                  setEditingRepository(false);
                }}
              >
                取消
              </UiButton>
            )}
          </div>
          {validation && <MessageFeedback id="forge-repo-error">{validation}</MessageFeedback>}
        </form>
      )}
      <div className="forge-layout" data-request-open={!!selected}>
        <div
          className="forge-main git-pane-scroll"
          role="region"
          aria-label="合并请求列表"
          tabIndex={0}
        >
          <div className="forge-list-toolbar">
            <ManagementSearch value={query} onChange={setQuery} label="搜索已加载的合并请求" />
            {target && connection?.identity && (
              <UiButton className="secondary" onClick={() => setCreating(true)}>
                创建请求
              </UiButton>
            )}
            <Select
              label="合并请求状态"
              value={filter}
              options={[
                { value: "open", label: "待处理" },
                { value: "closed", label: "已关闭" },
                { value: "all", label: "全部" },
              ]}
              onValueChange={setFilter}
            />
          </div>
          <div className="forge-request-list">
            {filtered.map((item) => (
              <UiButton
                className="forge-request-item"
                key={item.id}
                aria-pressed={selected?.id === item.id}
                onClick={() => setSelected(item)}
              >
                <GitPullRequest size={17} aria-hidden="true" />
                <span>
                  <strong>
                    #{item.number} {item.title}
                  </strong>
                  <small>
                    {item.author} · {item.sourceBranch} → {item.targetBranch}
                  </small>
                </span>
                <em>{item.draft ? "草稿" : forgeState(item.state)}</em>
              </UiButton>
            ))}
          </div>
          <PageFeedback
            page={requests}
            retry={() => {
              setStatusRevision((value) => value + 1);
              requests.retry();
            }}
            extra={
              target && (
                <UiButton
                  className="text-button"
                  onClick={() => {
                    const path = provider === "gitlab" ? "/-/merge_requests" : "/pulls";
                    openWorkspaceBrowser(target + path);
                  }}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  在浏览器中查看
                </UiButton>
              )
            }
          />
          {!requests.busy && !requests.error && !filtered.length && (
            <div className="forge-empty">
              <GitPullRequest size={20} aria-hidden="true" />
              {target
                ? query
                  ? `已加载的 ${requests.items.length} 条请求中没有匹配项`
                  : "当前筛选范围没有合并请求"
                : "输入仓库地址后查看合并请求"}
              {requests.hasNext && query && <p>搜索仅覆盖已加载的请求，可继续加载后搜索。</p>}
            </div>
          )}
          {target && (
            <ForgeWriteHistory
              key={target}
              repositoryUrl={target}
              revision={writeRevision}
              visible={visible}
            />
          )}
        </div>
        <SplitHandle label="调整合并请求列表和详情列宽" minimumRight={240} />
        <div
          className="forge-main forge-inspector git-pane-scroll"
          role="region"
          aria-label="请求详情"
          tabIndex={0}
        >
          {selected ? (
            <RequestDetail
              key={`${selected.id}:${connection?.identity || "anonymous"}`}
              request={selected}
              sessionId={sessionId}
              link={link}
              setLink={setLink}
              onBack={() => setSelected(undefined)}
              onBranch={target === detectedRepository() ? onBranch : undefined}
              onGraph={target === detectedRepository() ? onGraph : undefined}
              localRefs={target === detectedRepository() ? localRefs : []}
              connection={connection}
              visible={visible}
              onWritten={() => setWriteRevision((v) => v + 1)}
            />
          ) : (
            <div className="git-pane-empty">
              <GitPullRequest size={20} aria-hidden="true" />
              <p>选择合并请求查看详情</p>
            </div>
          )}
        </div>
      </div>
      {creating && target && connection?.identity && (
        <ForgeWriteDialog
          kind="create"
          initialSource={sourceBranch && target === detectedRepository() ? sourceBranch : undefined}
          repositoryUrl={target}
          connection={connection}
          onClose={() => setCreating(false)}
          onWritten={(receipt) => {
            setWriteRevision((v) => v + 1);
            if (receipt.status === "succeeded") requests.reload();
          }}
        />
      )}
      {customOpen && (
        <ConnectionForm
          provider="gitlab"
          host=""
          custom
          onClose={() => setCustomOpen(false)}
          onChange={(value) => {
            setServices((previous) => [...previous.filter((s) => s.host !== value.host), value]);
            setProvider(value.provider);
            setHost(value.host);
            setCustomOpen(false);
          }}
        />
      )}
      {accountOpen && (
        <ConnectionForm
          provider={provider}
          host={host}
          connection={connection}
          onDisconnect={disconnect}
          onClose={() => setAccountOpen(false)}
          onChange={(value) => {
            if (connectionVersion === accountGeneration.current) {
              setConnection(value);
              setConnectionError("");
              requests.reload();
            }
          }}
        />
      )}
    </section>
  );
}
function RequestDetail({
  request,
  sessionId,
  link,
  setLink,
  onBack,
  connection,
  visible,
  onWritten,
  onBranch,
  onGraph,
  localRefs = [],
}: {
  request: ForgeRequest;
  sessionId?: string;
  link?: ForgeLink;
  setLink: (link?: ForgeLink) => void;
  onBack: () => void;
  connection?: ForgeConnection;
  visible: boolean;
  onWritten: () => void;
} & LocalNavigation) {
  const [detail, setDetail] = useState(request),
    [detailError, setDetailError] = useState("");
  const [view, setView] = useState("overview"),
    [commentKind, setCommentKind] = useState("discussion");
  const [file, setFile] = useState<ForgeFile>();
  const [writing, setWriting] = useState<ForgeWriteAction["kind"]>();
  const [revision, setRevision] = useState(0);
  const [refreshWarning, setRefreshWarning] = useState("");
  useEffect(() => {
    if (!visible) setWriting(undefined);
  }, [visible]);
  const github = request.repositoryUrl.startsWith("https://github.com/");
  useEffect(() => {
    let live = true;
    setDetailError("");
    void forgeClient
      .detail(request.repositoryUrl, request.number)
      .then((value) => {
        if (live) setDetail(value);
      })
      .catch((error) => {
        if (live) setDetailError(errorText(error));
      });
    return () => {
      live = false;
    };
  }, [request.id, revision]);
  const key = `${request.repositoryUrl}:${request.number}:${revision}`;
  function written(receipt: ForgeWriteReceipt) {
    // This does not await a refresh: its failure must never turn a confirmed
    // remote write into an apparent failed submission.
    onWritten();
    if (receipt.status !== "succeeded") return;
    setRefreshWarning("操作结果已保存。若列表刷新失败，可返回后重新加载；无需再次提交。");
    setRevision((v) => v + 1);
  }
  const checks = usePage<ForgeCheck>(
    (page) => forgeClient.checks(request.repositoryUrl, request.number, page),
    key,
  );
  const reviews = usePage<ForgeComment>(
    (page) => forgeClient.comments(request.repositoryUrl, request.number, "reviews", page),
    github ? key : "",
  );
  const discussion = usePage<ForgeComment>(
    (page) => forgeClient.comments(request.repositoryUrl, request.number, commentKind, page),
    view === "comments" && commentKind !== "reviews" ? `${key}:${commentKind}` : "",
  );
  const comments = commentKind === "reviews" ? reviews : discussion;
  const files = usePage<ForgeFile>(
    (page) => forgeClient.files(request.repositoryUrl, request.number, page),
    view === "files" ? key : "",
  );
  const sourceRef = localRefs.find(
    (ref) =>
      ref.name === detail.sourceBranch ||
      (ref.name.endsWith("/" + detail.sourceBranch) && ref.ref.startsWith("refs/remotes/")),
  );
  const targetRef = localRefs.find((ref) => ref.name === detail.targetBranch);
  const blocked = detailError
    ? "详情刷新失败，请重试并确认当前版本。"
    : mergeBlockReason(detail, checks, github ? reviews : undefined);
  const passedChecks = checks.items.filter((check) => checkState(check) === "success").length;
  const linked = link?.repositoryUrl === request.repositoryUrl && link.number === request.number;
  const [associationError, setAssociationError] = useState("");
  async function associate() {
    const next = linked
      ? null
      : {
          repositoryUrl: detail.repositoryUrl,
          number: detail.number,
          title: detail.title,
          webUrl: detail.webUrl,
        };
    try {
      await window.lumo.invoke("git.forge.associate", {
        link: next,
        expectedSession: sessionId ?? "",
      });
      setLink(next ?? undefined);
      setAssociationError("");
    } catch (error) {
      setAssociationError(errorText(error));
    }
  }
  return (
    <section className="forge-request-detail" data-reading-file={!!file} aria-label="合并请求详情">
      {associationError && <MessageFeedback>{associationError}</MessageFeedback>}
      <div className="forge-detail-actions">
        <UiButton className="text-button" onClick={onBack}>
          <ArrowLeft size={14} />
          返回列表
        </UiButton>
        <UiButton className="text-button" onClick={() => openWorkspaceBrowser(detail.webUrl)}>
          <ExternalLink size={14} />
          原页面
        </UiButton>
      </div>
      <h2>
        #{detail.number} {detail.title}
      </h2>
      <p className="forge-detail-meta">
        {forgeState(detail.state)} · {detail.author}
      </p>
      <div className="forge-branches">
        <UiButton
          type="button"
          disabled={!sourceRef || !onBranch}
          title={sourceRef ? "预览来源分支" : "本地尚未获取此引用"}
          onClick={() => sourceRef && onBranch?.(sourceRef.ref)}
        >
          {detail.sourceBranch}
        </UiButton>
        <span>→</span>
        <UiButton
          type="button"
          disabled={!targetRef || !onBranch}
          title={targetRef ? "预览目标分支" : "本地尚未获取此引用"}
          onClick={() => targetRef && onBranch?.(targetRef.ref)}
        >
          {detail.targetBranch}
        </UiButton>
      </div>
      {connection?.identity && (
        <div className="forge-write-actions">
          <UiButton className="secondary" onClick={() => setWriting("comment")}>
            发表评论
          </UiButton>
          {["open", "opened"].includes(detail.state) &&
            !detail.draft &&
            connection.provider !== "gitee" && (
              <>
                <UiButton
                  className="secondary"
                  disabled={!detail.headSha || !!detailError}
                  onClick={() => setWriting("review")}
                >
                  提交评审
                </UiButton>
                <UiButton
                  className="primary forge-merge-button"
                  disabled={!!blocked}
                  onClick={() => setWriting("merge")}
                >
                  合并到 {detail.targetBranch}
                </UiButton>
              </>
            )}
        </div>
      )}
      <div className="forge-readiness-summary">
        <span>{detail.draft ? "草稿" : forgeState(detail.state)}</span>
        <UiButton type="button" onClick={() => setView("checks")}>
          {passedChecks} / {checks.items.length}
          {checks.hasNext ? "+" : ""} 项检查通过
        </UiButton>
        {onGraph && sourceRef && (
          <UiButton type="button" onClick={() => onGraph(sourceRef.ref, detail.headSha)}>
            在提交图中查看
          </UiButton>
        )}
        {detail.headSha && <code>{detail.headSha.slice(0, 8)}</code>}
      </div>
      {blocked && (
        <p className="forge-block-reason" role="status">
          {blocked}
        </p>
      )}
      {refreshWarning && (
        <p className="forge-muted" role="status">
          {refreshWarning}
        </p>
      )}
      {detailError && <MessageFeedback>{detailError}</MessageFeedback>}
      {sessionId && (
        <UiButton
          className={`secondary forge-associate ${linked ? "linked" : ""}`}
          onClick={associate}
        >
          {linked ? <Unlink size={14} /> : <Link2 size={14} />}
          {linked ? "取消关联" : "关联当前会话"}
        </UiButton>
      )}

      <div className="forge-view-tabs" role="tablist" aria-label="请求内容">
        {[
          { id: "overview", label: "概览" },
          { id: "checks", label: "检查" },
          { id: "comments", label: "讨论与评审" },
          { id: "files", label: "文件变更" },
        ].map((item) => (
          <UiButton
            role="tab"
            id={`forge-tab-${item.id}`}
            aria-controls={`forge-view-${item.id}`}
            aria-selected={view === item.id}
            tabIndex={view === item.id ? 0 : -1}
            onKeyDown={(event) => {
              const ids = ["overview", "checks", "comments", "files"];
              const index = ids.indexOf(view);
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % ids.length
                  : event.key === "ArrowLeft"
                    ? (index + ids.length - 1) % ids.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? ids.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              setView(ids[next]);
              setFile(undefined);
              requestAnimationFrame(() =>
                document.getElementById("forge-tab-" + ids[next])?.focus(),
              );
            }}
            key={item.id}
            onClick={() => {
              setView(item.id);
              setFile(undefined);
            }}
          >
            {item.label}
          </UiButton>
        ))}
      </div>
      <div role="tabpanel" id={`forge-view-${view}`} aria-labelledby={`forge-tab-${view}`}>
        {view === "overview" ? (
          <div className="forge-overview">
            <h3>变更说明</h3>
            <p>{detail.body || "作者尚未填写请求说明。"}</p>
            <h3>合并前确认</h3>
            <UiButton type="button" onClick={() => setView("checks")}>
              {passedChecks} / {checks.items.length} 项检查通过 · 查看检查
            </UiButton>
            <p>平台会在提交时再次检查版本、权限与合并条件。</p>
          </div>
        ) : view === "checks" ? (
          <>
            <div className="forge-check-list">
              {checks.items.map((item) => (
                <div className="forge-check" key={item.id}>
                  <span className={`forge-check-dot ${checkState(item)}`} />
                  <span>{item.name}</span>
                  <small>{forgeState(item.conclusion || item.status)}</small>
                  {item.url && (
                    <UiButton
                      className="icon-button"
                      aria-label={`查看检查：${item.name}`}
                      onClick={() => openWorkspaceBrowser(item.url!)}
                    >
                      <ExternalLink size={13} />
                    </UiButton>
                  )}
                </div>
              ))}
            </div>
            <PageFeedback page={checks} />
            {!checks.busy && !checks.error && !checks.items.length && (
              <p className="forge-empty">没有检查记录</p>
            )}
          </>
        ) : view === "comments" ? (
          <>
            {github && (
              <Select
                label="评审类型"
                value={commentKind}
                options={[
                  { value: "discussion", label: "讨论" },
                  { value: "reviews", label: "评审结论" },
                  { value: "inline", label: "行内意见" },
                ]}
                onValueChange={setCommentKind}
              />
            )}
            <div className="forge-comment-list">
              {comments.items.map((item) => (
                <article key={item.id}>
                  <header>
                    <strong>{item.author}</strong>
                    <small>
                      {item.state
                        ? forgeState(item.state)
                        : item.createdAt
                          ? new Date(item.createdAt).toLocaleString("zh-CN")
                          : ""}
                    </small>
                  </header>
                  {item.path && (
                    <code>
                      {item.path}
                      {item.line ? `:${item.line}` : ""}
                    </code>
                  )}
                  <p>{item.body || "无文字意见"}</p>
                </article>
              ))}
            </div>
            <PageFeedback page={comments} />
            {!comments.busy && !comments.error && !comments.items.length && (
              <p className="forge-empty">没有讨论或评审记录</p>
            )}
          </>
        ) : (
          <>
            {file ? (
              <>
                <UiButton className="text-button" onClick={() => setFile(undefined)}>
                  <ArrowLeft size={14} />
                  变更列表
                </UiButton>
                <p className="forge-file-path">
                  {file.previousPath && file.previousPath !== file.path
                    ? `${file.previousPath} → `
                    : ""}
                  {file.path}
                </p>
                {file.truncated && (
                  <p className="forge-muted">
                    此文件可能为二进制、内容较大或服务端省略了差异，请打开原页面查看完整内容。
                  </p>
                )}
                {file.patch && (
                  <div className="forge-patch">
                    <Patch value={file.patch} />
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="forge-file-list">
                  {files.items.map((item) => (
                    <UiButton key={item.path} onClick={() => setFile(item)}>
                      <span>{item.path}</span>
                      <small className="lines-added">
                        {item.additions !== undefined && item.additions !== null
                          ? `+${item.additions}`
                          : ""}
                      </small>
                      <small className="lines-removed">
                        {item.deletions !== undefined && item.deletions !== null
                          ? `−${item.deletions}`
                          : ""}
                      </small>
                    </UiButton>
                  ))}
                </div>
                <PageFeedback page={files} />
                {!files.busy && !files.error && !files.items.length && (
                  <p className="forge-empty">没有可读取的文件变更</p>
                )}
              </>
            )}
          </>
        )}
      </div>
      {writing && connection?.identity && (
        <ForgeWriteDialog
          key={writing}
          kind={writing}
          repositoryUrl={request.repositoryUrl}
          request={detail}
          connection={connection}
          onClose={() => setWriting(undefined)}
          onWritten={written}
        />
      )}
    </section>
  );
}
