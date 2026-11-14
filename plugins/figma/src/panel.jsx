import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as Dialog from "@radix-ui/react-dialog";
import * as Select from "@radix-ui/react-select";
import {
  Plus,
  Settings2,
  Search,
  FilePenLine,
  Layers,
  Frame,
  ChevronDown,
  Check,
  X,
  RefreshCw,
  MousePointer2,
  ArrowUpRight,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  Trash2,
} from "lucide-react";
import { parseDesignLink, findNode, walk } from "./design.js";
import { createDesignClient } from "./client.js";
const client = createDesignClient((action, args) => lumo.invoke("figma." + action, args));
const api = (action, args = {}) => client.request(action, args);
const storage = {
  get: (key) => lumo.invoke("storage.get", { key }),
  set: (key, value) => lumo.invoke("storage.set", { key, value }),
};
const annotationKey = (key, id) => `annotations:${key}:${id}`;
function Spinner({ label = "正在加载" }) {
  return (
    <Loader2 className="spinner" size={18} role="status" aria-label={label} />
  );
}
function Pick({ value, onChange, options, label }) {
  return (
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger className="select-trigger" aria-label={label}>
        <Select.Value />
        <Select.Icon>
          <ChevronDown size={14} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="select-content"
          position="popper"
          sideOffset={5}
          collisionPadding={8}
        >
          <Select.ScrollUpButton className="select-scroll">
            ⌃
          </Select.ScrollUpButton>
          <Select.Viewport>
            {options.map((o) => (
              <Select.Item key={o.id} value={o.id} className="select-option">
                <Select.ItemText>{o.name}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check size={14} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
          <Select.ScrollDownButton className="select-scroll">
            ⌄
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
function Modal({ open, onOpenChange, title, id, children }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content id={id} className="modal" aria-describedby={undefined}>
          <header className="modal-header">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label={`关闭${title}`}>
              <X size={17} />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function Preview({
  fileKey,
  version,
  node,
  onChoose,
  annotations = [],
  onPoint,
  onEdit,
  marking = false,
  revision = 0,
}) {
  const [image, setImage] = useState(null),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(0);
  useEffect(() => {
    let alive = true;
    setImage(null);
    setError("");
    const force = attempt !== lastAttempt.current;
    lastAttempt.current = attempt;
    api("render", {
      fileKey,
      nodeId: node.id,
      format: "png",
      version,
      force,
    })
      .then((result) => {
        if (alive) setImage(result);
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [fileKey, version, node.id, revision, attempt]);
  return (
    <div
      className={`canvas${marking ? " marking" : ""}`}
      aria-label="设计画布"
      aria-busy={!image && !error}
    >
      {image ? (
        <div
          className="preview"
          onClick={(e) => {
            if (!marking) return;
            const r = e.currentTarget.getBoundingClientRect();
            onPoint?.({
              x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
              y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
            });
          }}
        >
          <img
            src={`data:${image.mime};base64,${image.data}`}
            alt={node.name}
          />
          {annotations.map((a, i) => (
            <UiButton
              key={a.id}
              className="pin"
              style={{ left: a.x * 100 + "%", top: a.y * 100 + "%" }}
              aria-label={`编辑标注 ${i + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                onEdit?.(a);
              }}
            >
              {i + 1}
            </UiButton>
          ))}
        </div>
      ) : error ? (
        <div className="preview-error">
          <ImageIcon size={26} />
          <p>{error}</p>
          <UiButton
            className="secondary"
            onClick={() => setAttempt((v) => v + 1)}
          >
            <RefreshCw size={14} />
            重新加载
          </UiButton>
        </div>
      ) : (
        <Spinner label={`加载预览：${node.name}`} />
      )}
      {onChoose && (
        <UiButton className="frame-caption" onClick={() => onChoose(node.id)}>
          <Frame size={14} />
          <span>{node.name}</span>
          <ArrowUpRight size={14} />
        </UiButton>
      )}
    </div>
  );
}
function SidebarSplitter({ width, onChange, onCommit }) {
  const drag = useRef(null);
  const limit = (el) =>
    Math.max(
      110,
      Math.min(400, el.parentElement.getBoundingClientRect().width / 2),
    );
  return (
    <div
      className="design-splitter"
      role="separator"
      aria-label="调整设计稿列表宽度"
      aria-orientation="vertical"
      aria-valuemin={110}
      aria-valuemax={400}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width, next: width };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const next = Math.max(
          110,
          Math.min(
            limit(e.currentTarget),
            drag.current.width + e.clientX - drag.current.x,
          ),
        );
        drag.current.next = next;
        onChange(next);
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        const value = drag.current.next;
        drag.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
        onCommit(value);
      }}
      onPointerCancel={() => {
        if (drag.current) {
          onCommit(drag.current.next);
          drag.current = null;
        }
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const next =
          e.key === "Home"
            ? 110
            : e.key === "End"
              ? limit(e.currentTarget)
              : Math.max(
                  110,
                  Math.min(
                    limit(e.currentTarget),
                    width + (e.key === "ArrowRight" ? 16 : -16),
                  ),
                );
        onChange(next);
        onCommit(next);
      }}
    />
  );
}
function App() {
  const [sidebarWidth, setSidebarWidth] = useState(180);
  const saveSidebar = (width) =>
    void storage.set("layout", { sidebarWidth: width }).catch(() => {});

  const [config, setConfig] = useState({ items: [], active: "" }),
    [connected, setConnected] = useState(false),
    [account, setAccount] = useState("尚未连接"),
    [initial, setInitial] = useState(true);
  const [file, setFile] = useState(null),
    [selected, setSelected] = useState(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [query, setQuery] = useState("");
  const [settings, setSettings] = useState(false),
    [addOpen, setAddOpen] = useState(false),
    [token, setToken] = useState(""),
    [showToken, setShowToken] = useState(false),
    [secretLoading, setSecretLoading] = useState(false),
    [saving, setSaving] = useState(false),
    [tokenError, setTokenError] = useState("");
  const [url, setUrl] = useState(""),
    [designName, setDesignName] = useState(""),
    [addError, setAddError] = useState("");
  const [annotations, setAnnotations] = useState([]),
    [marking, setMarking] = useState(false),
    [annotation, setAnnotation] = useState(null),
    [annotationError, setAnnotationError] = useState(""),
    [revision, setRevision] = useState(0),
    [frameLimit, setFrameLimit] = useState(12);
  const epoch = useRef(0),
    nodeEpoch = useRef(0),
    configRef = useRef(config),
    refreshKey = useRef(null);
  const sync = () => {
    client.clear();
    refreshKey.current = configRef.current.active;
    setRevision((v) => v + 1);
  };
  configRef.current = config;
  const current = config.items.find((d) => d.fileKey === config.active);
  const save = async (next) => {
    await storage.set("designs", next);
    configRef.current = next;
    setConfig(next);
  };
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [status, saved, legacy, layout] = await Promise.all([
          api("status"),
          storage.get("designs"),
          storage.get("source"),
          storage.get("layout"),
        ]);
        if (!alive) return;
        if (Number.isFinite(layout?.sidebarWidth))
          setSidebarWidth(Math.max(110, Math.min(400, layout.sidebarWidth)));
        setConnected(status.connected);
        setAccount(status.name || "尚未连接");
        let next = Array.isArray(saved?.items)
          ? saved
          : { items: [], active: "" };
        if (!next.items.length && legacy?.url) {
          const link = parseDesignLink(legacy.url);
          next = { items: [{ ...link, name: "设计稿" }], active: link.fileKey };
          await storage.set("designs", next);
        }
        configRef.current = next;
        setConfig(next);
      } catch (e) {
        if (alive) setError(e.message);
      } finally {
        if (alive) setInitial(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const choose = async (id, source = file) => {
    const stamp = ++nodeEpoch.current,
      doc = epoch.current,
      key = configRef.current.active;
    setLoading(true);
    setMarking(false);
    setError("");
    setFrameLimit(12);
    try {
      const shallow = findNode(source?.document, id);
      // depth=2 already contains the page's frame list. The agent can fetch
      // complete descendants later when it needs them.
      const result = shallow?.type === "CANVAS" && Array.isArray(shallow.children)
        ? { nodes: { [id]: { document: shallow } } }
        : await api("nodes", {
        fileKey: key,
        ids: [id],
        version: source?.version,
      });
      if (stamp !== nodeEpoch.current || doc !== epoch.current) return;
      if (result._lumoCache?.message) setNotice(result._lumoCache.message);
      const node = result.nodes?.[id]?.document;
      if (!node) throw Error("节点已被删除或无法读取");
      if (shallow) Object.assign(shallow, node);
      setSelected(node);
      if (source) setFile({ ...source });
      const values = await storage.get(annotationKey(key, id));
      if (stamp !== nodeEpoch.current || doc !== epoch.current) return;
      setAnnotations(Array.isArray(values) ? values : []);
      const next = configRef.current;
      await save({
        ...next,
        items: next.items.map((d) =>
          d.fileKey === key ? { ...d, nodeId: id } : d,
        ),
      });
    } catch (e) {
      if (stamp === nodeEpoch.current && doc === epoch.current)
        setError(e.message);
    } finally {
      if (stamp === nodeEpoch.current && doc === epoch.current)
        setLoading(false);
    }
  };
  useEffect(() => {
    if (initial) return;
    const stamp = ++epoch.current;
    ++nodeEpoch.current;
    setFile(null);
    setSelected(null);
    setAnnotations([]);
    setMarking(false);
    setError("");
    if (!connected || !config.active) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const force = refreshKey.current === config.active;
    refreshKey.current = null;
    (async () => {
      try {
        const next = await api("file", {
          fileKey: config.active,
          force,
        });
        if (stamp !== epoch.current) return;
        if (!next.document) throw Error("设计稿没有可读取的页面");
        setNotice(next._lumoCache?.message || "");
        setFile(next);
        const saved = configRef.current;
        const item = saved.items.find((d) => d.fileKey === config.active);
        await save({
          ...saved,
          items: saved.items.map((d) =>
            d.fileKey === config.active
              ? { ...d, name: d.customName || next.name || d.name }
              : d,
          ),
        });
        if (stamp !== epoch.current) return;
        const id = item?.nodeId || next.document.children?.[0]?.id;
        if (id) await choose(id, next);
        else setLoading(false);
      } catch (e) {
        if (stamp === epoch.current) {
          setError(e.message);
          setLoading(false);
        }
      }
    })();
    return () => {
      ++epoch.current;
      ++nodeEpoch.current;
    };
  }, [initial, connected, config.active, revision]);
  const openSettings = async () => {
    setSettings(true);
    setShowToken(false);
    setToken("");
    setTokenError("");
    setSecretLoading(true);
    try {
      const value = await api("credential");
      setToken(value.token || "");
    } catch (e) {
      setTokenError("无法读取已保存的令牌，请重试或输入新令牌");
    } finally {
      setSecretLoading(false);
    }
  };
  const closeSettings = (value) => {
    setSettings(value);
    if (!value) {
      setToken("");
      setShowToken(false);
      setTokenError("");
    }
  };
  const add = async (e) => {
    e.preventDefault();
    setSaving(true);
    setAddError("");
    try {
      const link = parseDesignLink(url),
        next = configRef.current,
        old = next.items.find((d) => d.fileKey === link.fileKey);
      if (!old && next.items.length >= 100)
        throw Error("最多管理 100 个设计稿");
      const item = {
        ...old,
        ...link,
        name: designName.trim() || old?.name || "设计稿",
        customName: designName.trim() || old?.customName,
      };
      await save({
        items: [...next.items.filter((d) => d.fileKey !== link.fileKey), item],
        active: link.fileKey,
      });
      setAddOpen(false);
      setUrl("");
      setDesignName("");
      if (next.active === link.fileKey) setRevision((v) => v + 1);
    } catch (e) {
      setAddError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (key) => {
    try {
      const next = configRef.current,
        items = next.items.filter((d) => d.fileKey !== key);
      await save({
        items,
        active: next.active === key ? items[0]?.fileKey || "" : next.active,
      });
    } catch (e) {
      setError(e.message);
    }
  };
  const edit = (a) => {
    setAnnotationError("");
    setAnnotation(
      a || {
        id: crypto.randomUUID(),
        x: 0.5,
        y: 0.5,
        trigger: "点击",
        target: "",
        description: "",
      },
    );
  };
  const persistAnnotations = async (next) => {
    await storage.set(annotationKey(config.active, selected.id), next);
    setAnnotations(next);
  };
  const attach = async () => {
    if (!selected || saving) return;
    setSaving(true);
    setNotice("");
    try {
      const reference = await lumo.invoke("agent.attachContext", {
        label: `${current.name} / ${selected.name}`,
        scope: { fileKey: config.active, nodeId: selected.id },
        dataKey: annotationKey(config.active, selected.id),
      });
      await lumo.invoke("composer.write", {
        mode: "append",
        text: `请根据设计稿「${current.name}」中的「${selected.name}」实现页面。设计引用：${reference.id}。请通过 lumo_plugins 提供的设计节点、预览和交互标注工具按需查询；先核对交互标注，再实现并验证。`,
      });
      setNotice("设计引用已添加到会话");
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const gallery =
    selected && ["CANVAS", "DOCUMENT", "SECTION"].includes(selected.type);
  const frames = gallery
    ? (selected.children || []).filter(
        (n) => n.visible !== false && n.type !== "SLICE",
      )
    : [];
  const nodes = walk(file?.document, 2000).nodes.filter(
    (n) =>
      ["CANVAS", "FRAME", "COMPONENT", "SECTION", "COMPONENT_SET"].includes(
        n.type,
      ) && n.visible !== false,
  );
  return (
    <div className="shell">
      <header className="bar">
        <div className="brand">
          <FilePenLine size={17} />
          <strong>设计稿</strong>
          <span
            className={`connection-dot ${connected ? "connected" : ""}`}
            title={connected ? `已连接：${account}` : "尚未连接"}
          />
        </div>
        <div className="bar-actions">
          <UiButton
            id="add-design"
            className="secondary compact"
            onClick={() => setAddOpen(true)}
          >
            <Plus size={15} />
            <span>添加设计稿</span>
          </UiButton>
          <UiButton
            id="settings"
            className="icon-button"
            title="令牌设置"
            aria-label="令牌设置"
            onClick={() => void openSettings()}
          >
            <Settings2 size={17} />
          </UiButton>
        </div>
      </header>
      <p
        id="notice"
        className={error ? "error" : ""}
        role={error ? "alert" : "status"}
      >
        {error || notice}
      </p>
      <div
        className="layout"
        style={{ "--sidebar-width": sidebarWidth + "px" }}
      >
        <aside className="sidebar">
          <div className="search">
            <Search size={14} />
            <UiInput
              aria-label="搜索设计稿"
              placeholder="搜索设计稿"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <h3>
            我的设计稿 <span>{config.items.length}</span>
          </h3>
          <div id="designs" aria-label="设计稿列表">
            {config.items
              .filter((d) =>
                d.name?.toLowerCase().includes(query.toLowerCase()),
              )
              .map((d) => (
                <div
                  key={d.fileKey}
                  className={`source${d.fileKey === config.active ? " active" : ""}`}
                >
                  <UiButton
                    title={d.name}
                    onClick={() => void save({ ...config, active: d.fileKey })}
                  >
                    <FilePenLine size={14} />
                    <span>{d.name || "未命名设计稿"}</span>
                  </UiButton>
                  <UiButton
                    className="remove-source"
                    aria-label={`移除设计稿：${d.name}`}
                    title="移除设计稿"
                    onClick={() => void remove(d.fileKey)}
                  >
                    <X size={13} />
                  </UiButton>
                </div>
              ))}
            {!config.items.length && (
              <Empty size="compact" title="暂无设计稿" description="添加 Figma 链接后开始。" />
            )}
            {!!query &&
              !config.items.some((d) =>
                d.name?.toLowerCase().includes(query.toLowerCase()),
              ) && <Empty size="compact" title="没有匹配的设计稿" />}
          </div>
          <h3>页面</h3>
          <div id="pages" aria-label="设计页面">
            {file?.document?.children?.map((page) => (
              <UiButton
                key={page.id}
                className={`page${page.id === selected?.id || findNode(page, selected?.id) ? " active" : ""}`}
                onClick={() => void choose(page.id)}
                title={page.name}
              >
                <Layers size={14} />
                <span>{page.name}</span>
              </UiButton>
            ))}
          </div>
        </aside>
        <SidebarSplitter
          width={sidebarWidth}
          onChange={setSidebarWidth}
          onCommit={saveSidebar}
        />
        <main id="content" className="main">
          {initial || loading ? (
            <div className="empty">
              <Spinner label="加载设计稿" />
            </div>
          ) : !connected ? (
            <Empty title="连接你的设计工作区" description="保存 Figma 令牌后打开设计稿。">
              <UiButton onClick={() => void openSettings()}>设置令牌</UiButton>
            </Empty>
          ) : !current ? (
            <Empty title="暂无设计稿" description="添加设计稿链接，交给 Agent 继续工作。">
              <UiButton onClick={() => setAddOpen(true)}>
                <Plus size={15} />
                添加设计稿
              </UiButton>
            </Empty>
          ) : (
            <>
              <header className="heading">
                <div className="design-heading">
                  <strong title={current.name}>{current.name}</strong>
                  <span className="muted">
                    {gallery
                      ? `${frames.length} 个可见图层`
                      : selected?.name || "选择设计内容"}
                  </span>
                </div>
                <UiButton
                  className="icon-button"
                  aria-label="同步设计稿"
                  title="同步设计稿"
                  onClick={sync}
                >
                  <RefreshCw size={15} />
                </UiButton>
              </header>
              {!!selected && (
                <>
                  <div className="canvas-toolbar">
                    <Pick
                      value={selected.id}
                      onChange={(id) => void choose(id)}
                      options={
                        nodes.some((n) => n.id === selected.id)
                          ? nodes
                          : [...nodes, selected]
                      }
                      label="选择设计内容"
                    />
                    <span className="canvas-type">
                      {gallery ? "页面总览" : "画框预览"}
                    </span>
                  </div>
                  {gallery ? (
                    <>
                      <div className="frame-grid">
                        {frames.slice(0, frameLimit).map((node) => (
                          <Preview
                            key={node.id}
                            fileKey={config.active}
                            version={file?.version}
                            node={node}
                            revision={revision}
                            onChoose={(id) => void choose(id)}
                          />
                        ))}
                      </div>
                      {!frames.length && (
                        <div className="empty small">
                          <ImageIcon size={28} />
                          <p>这个页面没有可见图层，请选择其他页面。</p>
                        </div>
                      )}
                      {frames.length > frameLimit && (
                        <UiButton
                          className="secondary"
                          onClick={() => setFrameLimit((v) => v + 12)}
                        >
                          加载更多画框
                        </UiButton>
                      )}
                    </>
                  ) : (
                    <Preview
                      fileKey={config.active}
                      version={file?.version}
                      node={selected}
                      revision={revision}
                      marking={marking}
                      annotations={annotations}
                      onPoint={(p) =>
                        edit({
                          id: crypto.randomUUID(),
                          ...p,
                          trigger: "点击",
                          target: "",
                          description: "",
                        })
                      }
                      onEdit={edit}
                    />
                  )}
                  <div className="actions">
                    <UiButton
                      className={`secondary ${marking ? "selected" : ""}`}
                      disabled={gallery}
                      onClick={() => setMarking((v) => !v)}
                    >
                      <MousePointer2 size={14} />
                      {marking ? "退出标注" : "标注交互"}
                    </UiButton>
                    <UiButton
                      className="icon-button"
                      aria-label="重载预览"
                      title="重载预览"
                      onClick={() => setRevision((v) => v + 1)}
                    >
                      <RefreshCw size={14} />
                    </UiButton>
                    <UiButton
                      id="add-context"
                      disabled={saving}
                      onClick={() => void attach()}
                    >
                      {saving ? <Spinner /> : <Plus size={15} />}添加到会话
                    </UiButton>
                  </div>
                  {marking && (
                    <p className="marking-hint">
                      点击预览中的位置，添加交互说明
                    </p>
                  )}
                  {!!annotations.length && (
                    <section className="annotations" aria-label="交互标注">
                      <h3>
                        交互标注 <span>{annotations.length}</span>
                      </h3>
                      {annotations.map((a, i) => (
                        <div key={a.id} className="annotation">
                          <strong className="annotation-number">{i + 1}</strong>
                          <div>
                            <small>
                              {a.trigger}
                              {a.target ? " → " + a.target : ""}
                            </small>
                            <p>{a.description}</p>
                          </div>
                          <UiButton
                            className="text-button"
                            onClick={() => edit(a)}
                          >
                            编辑
                          </UiButton>
                          <UiButton
                            className="icon-button"
                            aria-label={`删除标注 ${i + 1}`}
                            onClick={() =>
                              void persistAnnotations(
                                annotations.filter((v) => v.id !== a.id),
                              ).catch((e) => setError(e.message))
                            }
                          >
                            <Trash2 size={14} />
                          </UiButton>
                        </div>
                      ))}
                    </section>
                  )}
                </>
              )}
              {!selected && error && (
                <UiButton
                  className="secondary"
                  onClick={() => setRevision((v) => v + 1)}
                >
                  重试加载
                </UiButton>
              )}
            </>
          )}
        </main>
      </div>
      <Modal
        open={settings}
        onOpenChange={closeSettings}
        title="令牌设置"
        id="token-dialog"
      >
        <form
          id="connect-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            setTokenError("");
            try {
              const status = await api("connect", { token });
              client.clear();
              setConnected(status.connected);
              setAccount(status.name || "已连接");
              closeSettings(false);
              setRevision((v) => v + 1);
            } catch (e) {
              setTokenError(e.message);
            } finally {
              setSaving(false);
            }
          }}
        >
          <p id="account-status" className="account-status">
            <span
              className={`connection-dot ${connected ? "connected" : ""}`}
            />
            {account}
          </p>
          <label htmlFor="token">Figma 个人访问令牌</label>
          <div className="secret-input">
            <UiInput
              id="token"
              type={showToken ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              disabled={secretLoading}
              placeholder={
                secretLoading
                  ? "正在读取已保存的令牌…"
                  : "输入 Figma 个人访问令牌"
              }
            />
            <UiButton
              type="button"
              className="icon-button"
              aria-label={showToken ? "隐藏令牌" : "显示令牌"}
              aria-pressed={showToken}
              disabled={secretLoading || !token}
              onClick={() => setShowToken((v) => !v)}
            >
              {showToken ? <EyeOff size={16} /> : <Eye size={16} />}
            </UiButton>
          </div>
          <p className="form-hint">
            令牌只保存在本机，不会发送给 Agent。需开启账号与文件读取权限。
          </p>
          <p id="token-error" className="error" role="alert">
            {tokenError}
          </p>
          <footer className="modal-actions">
            <UiButton
              id="disconnect"
              type="button"
              className="text-button danger"
              disabled={!connected || saving}
              onClick={async () => {
                try {
                  await api("disconnect");
                  client.clear();
                  setConnected(false);
                  setAccount("尚未连接");
                  closeSettings(false);
                } catch (e) {
                  setTokenError(e.message);
                }
              }}
            >
              断开连接
            </UiButton>
            <UiButton
              type="button"
              className="secondary"
              onClick={() => closeSettings(false)}
            >
              取消
            </UiButton>
            <UiButton id="connect" disabled={saving || secretLoading || !token}>
              {saving ? <Spinner /> : null}保存令牌
            </UiButton>
          </footer>
        </form>
      </Modal>
      <Modal
        open={addOpen}
        onOpenChange={setAddOpen}
        title="添加设计稿"
        id="design-dialog"
      >
        <form id="source-form" onSubmit={add}>
          <label htmlFor="design-url">Figma 链接</label>
          <UiInput
            id="design-url"
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.figma.com/design/…"
          />
          <label htmlFor="design-name">名称（可选）</label>
          <UiInput
            id="design-name"
            maxLength={120}
            value={designName}
            onChange={(e) => setDesignName(e.target.value)}
            placeholder="使用设计稿名称"
          />
          <p id="design-error" className="error" role="alert">
            {addError}
          </p>
          <footer className="modal-actions">
            <UiButton
              className="secondary"
              type="button"
              onClick={() => setAddOpen(false)}
            >
              取消
            </UiButton>
            <UiButton disabled={saving}>
              {saving ? <Spinner /> : <Plus size={14} />}添加
            </UiButton>
          </footer>
        </form>
      </Modal>
      <Modal
        open={!!annotation}
        onOpenChange={(value) => {
          if (!value) setAnnotation(null);
        }}
        title="交互标注"
        id="annotation-dialog"
      >
        {annotation && (
          <form
            id="annotation-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setSaving(true);
              try {
                if (!annotation.description.trim())
                  throw Error("请填写交互说明");
                await persistAnnotations([
                  ...annotations.filter((a) => a.id !== annotation.id),
                  { ...annotation, nodeId: selected.id, updatedAt: Date.now() },
                ]);
                setAnnotation(null);
              } catch (e) {
                setAnnotationError(e.message);
              } finally {
                setSaving(false);
              }
            }}
          >
            <label htmlFor="trigger">触发方式</label>
            <Pick
              label="触发方式"
              value={annotation.trigger}
              onChange={(trigger) => setAnnotation({ ...annotation, trigger })}
              options={["点击", "悬停", "输入", "滑动", "页面加载", "其他"].map(
                (name) => ({ id: name, name }),
              )}
            />
            <label htmlFor="target">目标页面或节点</label>
            <UiInput
              id="target"
              maxLength={200}
              value={annotation.target}
              onChange={(e) =>
                setAnnotation({ ...annotation, target: e.target.value })
              }
              placeholder="例如：详情页、保存按钮"
            />
            <label htmlFor="description">交互说明</label>
            <UiTextarea
              id="description"
              required
              maxLength={4000}
              value={annotation.description}
              onChange={(e) =>
                setAnnotation({ ...annotation, description: e.target.value })
              }
              placeholder="描述操作后的状态变化或跳转"
            />
            <p className="error" role="alert">
              {annotationError}
            </p>
            <footer className="modal-actions">
              <UiButton
                type="button"
                className="secondary"
                onClick={() => setAnnotation(null)}
              >
                取消
              </UiButton>
              <UiButton disabled={saving}>
                {saving ? <Spinner /> : null}保存标注
              </UiButton>
            </footer>
          </form>
        )}
      </Modal>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
