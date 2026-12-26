import { t as tr, useLocale } from "./locale.ts";
import { isReducedMotion } from "@lumo/ui/motion";
import type { DesignDocument } from "./document.ts";
import { VisualAnnotation } from "@lumo/ui/visual-annotation";
import { Empty, SearchInput } from "@lumo/ui";
import { MessageNotice } from "@lumo/ui";
import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton } from "@lumo/ui";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Modal } from "@lumo/ui/dialog";
import { Button, Input, Select, Textarea, ColorInput } from "./ui.tsx";
import {
  marqueeNodes,
  worldMatrix,
  localPoint,
  penPath,
  pathHandles,
  movePathHandle,
} from "./interaction.ts";
import { pathBox, pathString } from "./geometry.ts";
import { textLines } from "./text-layout.ts";
import { bindCanvasGestures } from "./canvas-gestures.ts";
import { previewDesign } from "./preview.ts";
import { AgentConstruction, constructionTargets } from "./AgentConstruction.tsx";
import { FloatingToolbar, PanelResize } from "./CanvasChrome.tsx";
import { reconcileDocument } from "./reconcile.ts";
import { importSvg } from "./import-svg.ts";
import { TokenPanel, TokenEditor, ResourcePanel } from "./library.tsx";
import {
  MousePointer2,
  Hand,
  Frame,
  Square,
  Type,
  Minus,
  Plus,
  Undo2,
  Redo2,
  Upload,
  Download,
  Layers,
  Palette,
  Component,
  ChevronRight,
  ChevronDown,
  Eye,
  EyeOff,
  LockKeyhole,
  Unlock,
  Trash2,
  Copy,
  Group,
  Ungroup,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  Link2,
  FolderOpen,
  Settings2,
  X,
  Check,
  LoaderCircle,
  PanelLeftClose,
  PanelRightClose,
  Maximize2,
  Move,
  FilePlus2,
  ArrowLeft,
  Diamond,
  Image as ImageIcon,
  AlertCircle,
  Ellipsis,
  PenTool,
  Pencil,
  Search,
  Sparkles,
} from "lucide-react";
import {
  newId,
  nodeTypeLabel,
  canvasFontFamily,
  baseNode,
  emptyDocument,
  starterDocument,
  absolutePosition,
  bounds,
  duplicateOperations,
  importTokens,
  exportTokens,
  bytesBase64,
  tokenApplyProps,
} from "./document.ts";
import {
  importFile,
  exportFig,
  exportSketch,
  exportSvg,
  imageExportSize,
  rgba,
} from "./formats.ts";
import { parseDesignLink } from "./design.ts";
const api = (action, args: any = {}) => lumo.invoke("design." + action, args);
const figma = (action, args: any = {}) => lumo.invoke("figma." + action, args);
const encoder = new TextEncoder();
const kindIcons: Record<string, any> = {
  PAGE: Layers,
  FRAME: Frame,
  GROUP: Group,
  TEXT: Type,
  RECTANGLE: Square,
  ELLIPSE: Component,
  COMPONENT: Diamond,
  INSTANCE: Diamond,
  IMAGE: ImageIcon,
  VECTOR: PenTool,
  LINE: Minus,
};
const inputTarget = (e) =>
  /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) ||
  e.target.isContentEditable ||
  !!e.target.closest?.('[role="combobox"],[role="listbox"]');
const sameElements = (before, after) =>
  before.length === after.length && before.every((value, index) => value === after[index]);
const pageCountLabel = (count: number) =>
  tr("{0} 个页面", count === 1 ? "{0} page" : "{0} pages", count);
const layerCountLabel = (count: number) =>
  tr("{0} 个图层", count === 1 ? "{0} layer" : "{0} layers", count);
function Studio() {
  const locale = useLocale();
  const [projects, setProjects] = useState<any>([]),
    [projectQuery, setProjectQuery] = useState(""),
    [delivery, setDelivery] = useState<any>(null),
    [openingDelivery, setOpeningDelivery] = useState(true),
    [collapsedNodes, setCollapsedNodes] = useState(new Set()),
    [agentEdits, setAgentEdits] = useState<any>(null),
    [doc, setDoc] = useState<any>(null),
    [focusRequest, setFocusRequest] = useState<any>(null),
    [page, setPage] = useState(""),
    [selection, setSelection] = useState<any>([]),
    [agentPicking, setAgentPicking] = useState(false),
    [annotation, setAnnotation] = useState<any>(null),
    [agentHover, setAgentHover] = useState<any>(null),
    [agentAttaching, setAgentAttaching] = useState(false),
    [tool, setTool] = useState("select"),
    [tab, setTab] = useState("layers"),
    [camera, setCamera] = useState<any>({ zoom: 0.45, pan: { x: 64, y: 64 } }),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [modal, setModal] = useState(""),
    [left, setLeft] = useState(() => innerWidth > 960),
    [right, setRight] = useState(() => innerWidth > 960),
    [dirty, setDirty] = useState(false),
    [gesture, setGesture] = useState<any>(null),
    [revisionError, setRevisionError] = useState(false),
    [deleting, setDeleting] = useState<any>(null);
  const [pen, setPen] = useState<any>([]),
    [vectorEdit, setVectorEdit] = useState<any>(null),
    [tokenDraft, setTokenDraft] = useState<any>(null),
    [tokenTarget, setTokenTarget] = useState("fill"),
    [svgSource, setSvgSource] = useState("");
  const [leftWidth, setLeftWidth] = useState(240),
    [rightWidth, setRightWidth] = useState(280);
  const [exportScope, setExportScope] = useState("page"),
    [exportFormat, setExportFormat] = useState("png");
  const docRef = useRef(doc),
    studio = useRef<any>(null),
    canvas = useRef<any>(null),
    sceneSvg = useRef<any>(null),
    currentPageRef = useRef(page),
    surfaceVisible = useRef(true),
    fileInput = useRef<any>(null),
    tokensInput = useRef<any>(null),
    assetInput = useRef<any>(null),
    pending = useRef(false),
    editing = useRef(false),
    dirtyRef = useRef(false),
    failed = useRef<any>(null),
    preview = useRef<any>(null),
    previewFrame = useRef(0),
    pointer = useRef<any>(null),
    clipboard = useRef<any>(null);
  dirtyRef.current = dirty;
  currentPageRef.current = page;
  const projectList = useRef<any>(null),
    projectListJob = useRef<any>(null);
  const attaching = useRef(false);
  const canvasActions = useRef<any>(null);
  const shapeCache = useRef(new WeakMap());
  const layerCache = useRef(new WeakMap());
  const layerTree = useRef<HTMLElement | null>(null);
  const selectedLayerId = selection.at(-1);
  useEffect(() => {
    const nodes = docRef.current?.nodes;
    if (!nodes || !selectedLayerId) return;
    const ancestors = new Set<string>();
    let parent = nodes[selectedLayerId]?.parentId;
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = nodes[parent]?.parentId;
    }
    setCollapsedNodes((previous) => {
      if (![...ancestors].some((id) => previous.has(id))) return previous;
      return new Set([...previous].filter((id) => !ancestors.has(String(id))));
    });
  }, [selection, doc?.id, page]);
  useEffect(() => {
    if (!left || tab !== "layers" || !selectedLayerId) return;
    const frame = requestAnimationFrame(() => {
      const tree = layerTree.current;
      const row =
        tree &&
        [...tree.querySelectorAll<HTMLElement>("[data-layer-id]")].find(
          (element) => element.dataset.layerId === selectedLayerId,
        );
      if (!tree || !row) return;
      const bounds = tree.getBoundingClientRect(),
        item = row.getBoundingClientRect();
      const headerHeight = tree.querySelector("header")?.getBoundingClientRect().height || 0;
      if (item.top < bounds.top + headerHeight || item.bottom > bounds.bottom) {
        tree.scrollTo({
          top: tree.scrollTop + item.top - bounds.top - (bounds.height - item.height) / 2,
          behavior: isReducedMotion() ? "instant" : "smooth",
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [selection, left, tab, collapsedNodes, page]);
  const penRef = useRef<any>([]);
  const { zoom, pan } = camera;
  const cameraRef = useRef(camera),
    cameraFrame = useRef(0);
  const updateCamera = useCallback((next) => {
    cameraRef.current = next;
    if (!cameraFrame.current)
      cameraFrame.current = requestAnimationFrame(() => {
        cameraFrame.current = 0;
        setCamera(cameraRef.current);
      });
  }, []);
  const setZoom = (value) =>
    updateCamera({
      ...cameraRef.current,
      zoom: typeof value === "function" ? value(cameraRef.current.zoom) : value,
    });
  const setPan = (value) =>
    updateCamera({
      ...cameraRef.current,
      pan: typeof value === "function" ? value(cameraRef.current.pan) : value,
    });
  useEffect(() => {
    if (!canvas.current) return;
    const unbind = bindCanvasGestures(canvas.current, () => cameraRef.current, updateCamera);
    return () => {
      unbind();
      cancelAnimationFrame(cameraFrame.current);
      cameraFrame.current = 0;
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = 0;
    };
  }, [doc?.id, updateCamera]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let previous: Record<string, any> = {
      width: element.clientWidth,
      height: element.clientHeight,
    };
    const observer = new ResizeObserver(() => {
      const next: Record<string, any> = {
        width: element.clientWidth,
        height: element.clientHeight,
      };
      const current = cameraRef.current;
      if (next.width !== previous.width || next.height !== previous.height)
        updateCamera({
          ...current,
          pan: {
            x: current.pan.x + (next.width - previous.width) / 2,
            y: current.pan.y + (next.height - previous.height) / 2,
          },
        });
      previous = next;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [doc?.id, updateCamera]);
  const setPenPoints = (points) => {
    penRef.current = points;
    setPen(points);
  };

  const loadList = async () => {
    if (!projectListJob.current)
      projectListJob.current = api("list")
        .then((list) => {
          projectList.current = list || [];
          setProjects(list || []);
          return list || [];
        })
        .finally(() => {
          projectListJob.current = null;
        });
    return projectListJob.current;
  };
  const accept = (value, keep = true) => {
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = 0;
    const next = reconcileDocument(preview.current || docRef.current, value);
    failed.current = null;
    preview.current = null;
    docRef.current = next;
    setDoc(next);
    setDirty(false);
    setRevisionError(false);
    setSelection((s) =>
      keep && s.every((id) => next.nodes[id]) ? s : keep ? s.filter((id) => next.nodes[id]) : [],
    );
    setPage((p) => (value.pageIds.includes(p) ? p : value.pageIds[0]));
  };
  const safe = async (fn) => {
    setError("");
    try {
      return await fn();
    } catch (e) {
      setError(e.message || String(e));
      return null;
    }
  };
  const [deliveryMenu, setDeliveryMenu] = useState<any>(null);
  const addDelivery = () => {
    setDeliveryMenu(null);
    void safe(async () => {
      const result = await lumo.invoke("artifact.reference");
      if (!result?.ok)
        throw Error(
          tr(
            "请在原会话中重新打开交付设计稿",
            "Reopen the delivered design from its original chat.",
          ),
        );
      setNotice(tr("已添加到会话", "Added to chat"));
    });
  };
  const open = async (id) =>
    safe(async () => {
      const value = await api("get", { projectId: id });
      accept(value, false);

      return value;
    });
  const create = async (document) =>
    safe(async () => {
      setBusy(true);
      try {
        const value = await api("create", {
          projectId: newId(),
          commandId: newId(),
          document,
        });
        accept(value, false);
        await loadList();
        setModal("");
        setPan({ x: 64, y: 64 });
        setZoom(0.45);

        return value;
      } finally {
        setBusy(false);
      }
    });
  useEffect(() => {
    safe(loadList);
  }, []);
  useEffect(() => {
    let disposed = false,
      pendingOpen = false,
      again = false;
    let handled = 0;
    const read = async () => {
      if (pendingOpen) {
        again = true;
        return;
      }
      pendingOpen = true;
      try {
        const request = await lumo.invoke("artifact.read");
        if (disposed || !request || request.revision === handled) return;
        setOpeningDelivery(true);
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current ||
          penRef.current.length
        )
          throw Error(
            tr(
              "请先完成当前设计的保存，再打开交付稿",
              "Save the current design before opening the delivered design.",
            ),
          );
        const bytes = Uint8Array.from(atob(request.data), (c) => c.charCodeAt(0));
        const imported = await importFile(new File([bytes], request.name));
        if (disposed) return;
        const list = projectList.current || (await loadList());
        if (disposed) return;
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current ||
          penRef.current.length
        )
          throw Error(
            tr(
              "请先完成当前设计的保存，再打开交付稿",
              "Save the current design before opening the delivered design.",
            ),
          );
        if (again) return;
        // Exports retain their native project ID. Reopen that project instead
        // of importing copies or merging the delivery into an unrelated page.
        const opened = list.some((project) => project.id === imported.id)
          ? await open(imported.id)
          : await create(imported);
        if (!opened) return;
        setDelivery({ ...request, projectId: opened.id, data: undefined });
        handled = request.revision;
        if (!disposed) setNotice(tr("已打开 {0}", "Opened {0}", request.name));
      } catch (e) {
        if (!disposed) setError(e.message || String(e));
      } finally {
        pendingOpen = false;
        if (!disposed) setOpeningDelivery(false);
        if (again && !disposed) {
          again = false;
          read();
        }
      }
    };
    read();
    const off = lumo.on("artifact.changed", read);
    const offContext = lumo.on("context.changed", read);
    return () => {
      disposed = true;
      off();
      offContext();
    };
  }, []);
  useEffect(() => {
    let disposed = false,
      handled = 0;
    const read = () =>
      safe(async () => {
        const request = await lumo.invoke("designReference.read");
        if (disposed || !request || request.revision === handled) return;
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current
        )
          throw Error(
            tr(
              "请先完成当前设计的保存，再定位引用节点",
              "Save the current design before going to the referenced node.",
            ),
          );
        const value =
          docRef.current?.id === request.projectId
            ? docRef.current
            : await api("get", { projectId: request.projectId });
        if (disposed) return;
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current
        )
          throw Error(
            tr("当前设计尚未保存，暂未切换节点", "Save the current design before switching nodes."),
          );
        const node = value.nodes[request.nodeId];
        if (!node)
          throw Error(
            tr(
              "引用的设计节点已删除，请重新选择",
              "The referenced node was deleted. Select another node.",
            ),
          );
        let parent = node;
        const visited = new Set();
        while (parent.parentId && value.nodes[parent.parentId] && !visited.has(parent.id)) {
          visited.add(parent.id);
          parent = value.nodes[parent.parentId];
        }
        if (!value.pageIds.includes(parent.id))
          throw Error(tr("无法定位节点所属页面", "Could not locate the node’s page."));
        if (docRef.current?.id !== value.id) accept(value, false);
        setPage(parent.id);
        setSelection(node.type === "PAGE" ? [] : [node.id]);
        setTab("layers");
        setFocusRequest({ ...request, node });
        handled = request.revision;
      });
    read();
    const off = lumo.on("designReference.changed", read);
    return () => {
      disposed = true;
      off();
    };
  }, []);
  useEffect(() => {
    let disposed = false,
      handled = 0,
      generation = 0;
    const read = () => {
      const current = ++generation;
      return safe(async () => {
        const resource = await lumo.invoke("resource.read");
        if (
          disposed ||
          current !== generation ||
          !resource ||
          resource.kind !== "design" ||
          resource.focusRevision === handled
        )
          return;
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current
        )
          throw Error(
            tr(
              "请先完成当前设计的保存，再打开会话设计稿",
              "Save the current design before opening a design from chat.",
            ),
          );
        const value = await api("get", { projectId: resource.id });
        if (disposed || current !== generation) return;
        if (
          pending.current ||
          dirtyRef.current ||
          failed.current ||
          editing.current ||
          pointer.current
        )
          throw Error(
            tr(
              "当前设计尚未保存，暂未切换项目",
              "Save the current design before switching projects.",
            ),
          );
        accept(value, false);
        setPage(value.pageIds.includes(resource.nodeId) ? resource.nodeId : value.pageIds[0]);
        setSelection([]);
        setTab("layers");
        handled = resource.focusRevision;
      });
    };
    read();
    const off = lumo.on("resource.changed", read);
    return () => {
      disposed = true;
      off();
    };
  }, []);
  const home = async () => {
    if (pending.current || dirty || failed.current) {
      setError(
        tr(
          "请先完成当前修改并核对保存结果，再返回项目管理台",
          "Finish editing and confirm the save before returning to projects.",
        ),
      );
      return;
    }
    setAgentPicking(false);
    setAgentHover(null);
    pointer.current = null;
    preview.current = null;
    setGesture(null);
    docRef.current = null;
    setDoc(null);
    setSelection([]);
    setModal("");
    await safe(loadList);
  };
  useEffect(
    () =>
      lumo.on("surface.changed", ({ visible }) => {
        surfaceVisible.current = visible;
        if (!visible) {
          setAgentEdits(null);
          setAnnotation(null);
        }
      }),
    [],
  );
  useEffect(() => {
    if (!doc) return;
    let stopped = false;
    let reading = false;
    const timer = setInterval(async () => {
      if (
        reading ||
        pending.current ||
        pointer.current ||
        editing.current ||
        !surfaceVisible.current
      )
        return;
      reading = true;
      try {
        const fresh = await api("get", {
          projectId: doc.id,
          knownRevision: docRef.current.revision,
        });
        if (
          fresh &&
          !stopped &&
          surfaceVisible.current &&
          !pending.current &&
          !pointer.current &&
          !editing.current &&
          docRef.current?.id === fresh.id &&
          fresh.revision > docRef.current.revision
        ) {
          const activePage = currentPageRef.current;
          const previous = docRef.current;
          const targets = constructionTargets(fresh, previous, activePage);
          if (targets.length && !previous.nodes[activePage]?.children.length)
            fit(null, fresh, activePage);
          accept(fresh);
          setAgentEdits(
            targets.length
              ? {
                  projectId: fresh.id,
                  page: activePage,
                  revision: fresh.revision,
                  targets,
                }
              : null,
          );
          setNotice(
            tr(
              "已同步 Agent 或另一窗口的设计修改",
              "Synced design changes from an agent or another window.",
            ),
          );
        }
      } catch (e) {
        if (!stopped) setError(e.message);
      } finally {
        reading = false;
      }
    }, 950);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [doc?.id]);
  useEffect(() => {
    if (!agentEdits) return;
    const timer = setTimeout(() => setAgentEdits(null), 3800);
    return () => clearTimeout(timer);
  }, [agentEdits]);
  useEffect(() => {
    setAgentEdits(null);
    setAnnotation(null);
  }, [doc?.id, page]);
  useEffect(() => lumo.on("context.changed", () => setAnnotation(null)), []);
  const mutate = async (operations, action = "apply", retry = false) => {
    if (!docRef.current || pending.current) return null;
    if (failed.current && !retry) {
      setError(
        tr(
          "上次修改尚未核对，请重试原请求或读取最新版本",
          "The last change is unconfirmed. Retry the original request or load the latest version.",
        ),
      );
      return null;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    const current = docRef.current;
    const request = retry
      ? failed.current
      : {
          action,
          args: {
            projectId: current.id,
            expectedRevision: current.revision,
            commandId: newId(),
            ...(action === "apply" ? { operations } : {}),
          },
        };
    try {
      const result = await Promise.race([
        api(request.action, request.args),
        new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(
                Error(
                  tr(
                    "保存回执超时。可重试原请求，系统会按命令 ID 去重。",
                    "The save confirmation timed out. You can retry the original request safely.",
                  ),
                ),
              ),
            18000,
          ),
        ),
      ]);
      if (docRef.current?.id === result.id) accept(result);
      return result;
    } catch (e) {
      failed.current = request;
      const message = e.message || String(e);
      setError(message);
      if (/^(设计版本冲突：|Design revision conflict:)/.test(message)) setRevisionError(true);
      return null;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const update = (id, props) => mutate([{ op: "update", id, props }]);
  const selected = doc?.nodes[selection[0]],
    currentPage = doc?.nodes[page];
  const fit = (target?: { nodeId?: string }, document = doc, pageId = page) => {
    if (!document || !canvas.current) return;
    const node = document.nodes[target?.nodeId];
    const b =
        node && node.type !== "PAGE"
          ? {
              ...absolutePosition(document, node.id),
              width: Math.max(1, node.width),
              height: Math.max(1, node.height),
            }
          : bounds(document, pageId),
      r = canvas.current.getBoundingClientRect(),
      z = Math.max(0.05, Math.min(2, (r.width - 120) / b.width, (r.height - 120) / b.height));
    setZoom(z);
    setPan({
      x: (r.width - b.width * z) / 2 - b.x * z,
      y: (r.height - b.height * z) / 2 - b.y * z,
    });
  };
  useEffect(() => {
    if (doc) {
      const frame = requestAnimationFrame(() => fit(focusRequest));
      return () => cancelAnimationFrame(frame);
    }
  }, [doc?.id, page, focusRequest]);
  const roots = () => selection.filter((id) => !selection.includes(doc.nodes[id]?.parentId));
  const remove = () =>
    selection.length &&
    mutate(roots().map((id) => ({ op: "delete", id }))).then((value) => value && setSelection([]));
  const duplicate = async () =>
    safe(async () => {
      const d = duplicateOperations(doc, roots());
      const value = await mutate(d.operations);
      if (value) setSelection(d.ids);
    });
  const group = async () => {
    const ids = roots();
    if (!ids.length) return;
    const parent = doc.nodes[ids[0]].parentId;
    if (!ids.every((id) => doc.nodes[id].parentId === parent)) {
      setError(tr("请选择同一个父节点下的图层", "Select layers with the same parent."));
      return;
    }
    const items = ids.map((id) => doc.nodes[id]),
      x = Math.min(...items.map((n) => n.x)),
      y = Math.min(...items.map((n) => n.y)),
      w = Math.max(...items.map((n) => n.x + n.width)) - x,
      h = Math.max(...items.map((n) => n.y + n.height)) - y,
      id = newId();
    const ops: any[] = [
      {
        op: "create",
        id,
        type: "GROUP",
        parentId: parent,
        props: { name: tr("分组", "Group"), x, y, width: w, height: h, fill: "none" },
      },
    ];
    for (const n of items)
      ops.push(
        { op: "move", id: n.id, parentId: id },
        { op: "update", id: n.id, props: { x: n.x - x, y: n.y - y } },
      );
    if (await mutate(ops)) setSelection([id]);
  };
  const ungroup = async () => {
    if (selected?.type !== "GROUP") return;
    const ops: any[] = [];
    for (const id of selected.children) {
      const n = doc.nodes[id];
      ops.push(
        { op: "move", id, parentId: selected.parentId },
        {
          op: "update",
          id,
          props: { x: n.x + selected.x, y: n.y + selected.y },
        },
      );
    }
    ops.push({ op: "delete", id: selected.id });
    if (await mutate(ops)) setSelection(selected.children);
  };
  const align = (axis) => {
    const items = roots().map((id) => doc.nodes[id]);
    if (items.length < 2) return;
    if (!items.every((n) => n.parentId === items[0].parentId)) {
      setError(
        tr("请选择同一个父节点下的图层来对齐", "Select layers with the same parent to align them."),
      );
      return;
    }
    const low = Math.min(...items.map((n) => n[axis.startsWith("x") ? "x" : "y"])),
      high = Math.max(
        ...items.map(
          (n) => n[axis.startsWith("x") ? "x" : "y"] + n[axis.startsWith("x") ? "width" : "height"],
        ),
      );
    mutate(
      items.map((n) => {
        const horizontal = axis.startsWith("x"),
          size = n[horizontal ? "width" : "height"];
        return {
          op: "update",
          id: n.id,
          props: {
            [horizontal ? "x" : "y"]: axis.endsWith("start")
              ? low
              : axis.endsWith("end")
                ? high - size
                : (low + high - size) / 2,
          },
        };
      }),
    );
  };
  const insert = async (type: string, position?: { x: number; y: number }) => {
    const parent =
      selected && ["FRAME", "GROUP", "COMPONENT"].includes(selected.type) ? selected.id : page;
    const origin = absolutePosition(doc, parent);
    const b = baseNode(type, parent, {
      x: position ? position.x - origin.x : 80,
      y: position ? position.y - origin.y : 80,
      ...(type === "FRAME"
        ? { name: tr("画框", "Frame"), width: 390, height: 844, fill: "#ffffff", clip: true }
        : type === "TEXT"
          ? {
              name: tr("文本", "Text"),
              text: tr("输入文字", "Enter text"),
              fontSize: 32,
              width: 240,
              height: 48,
              fill: "#182231",
            }
          : type === "LINE"
            ? {
                width: 200,
                height: 0,
                stroke: "#182231",
                strokeWidth: 2,
                fill: "none",
              }
            : type === "VECTOR"
              ? {
                  name: tr("路径", "Path"),
                  width: 200,
                  height: 120,
                  path: "M 0 100 L 100 0 L 200 100 Z",
                  pathWidth: 200,
                  pathHeight: 120,
                  fill: "#bdc6ff",
                }
              : {}),
    });
    const { id, type: kind, parentId, children, ...props } = b;
    if (await mutate([{ op: "create", id, type: kind, parentId, props }])) {
      setSelection([id]);
      setTool("select");
    }
  };
  const placeImported = async (imported) => {
    const ids = imported.pageIds.flatMap((id) => imported.nodes[id].children),
      copied = duplicateOperations(imported, ids, page);
    // Asset identifiers must not collide with existing project resources.
    const mapping = Object.fromEntries(
      Object.keys(imported.assets || {}).map((id) => [id, newId()]),
    );
    for (const op of copied.operations)
      if (op.props?.assetId) op.props.assetId = mapping[op.props.assetId];
    if (Object.keys(mapping).length)
      copied.operations.unshift({
        op: "assets",
        assets: Object.fromEntries(
          Object.entries(imported.assets).map(([id, a]) => [mapping[id], a]),
        ),
      });
    const result = await mutate(copied.operations);
    if (result) {
      setSelection(copied.ids);
      setTool("select");
      setTab("layers");
    }
    return result;
  };
  const insertVector = async (vector) => {
    const n = baseNode("VECTOR", page, {
      name: vector.name,
      x: 80,
      y: 80,
      width: 160,
      height: 160,
      path: vector.path,
      pathWidth: 100,
      pathHeight: 100,
      fill: "#5267df",
    });
    const { id, type, parentId, children, ...props } = n;
    if (await mutate([{ op: "create", id, type, parentId, props }])) {
      setSelection([id]);
      setTab("layers");
    }
  };
  const insertAsset = async (id) =>
    safe(async () => {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(Error(tr("无法读取图片素材", "Could not read the image.")));
        image.src = `data:${doc.assets[id].mime};base64,${doc.assets[id].data}`;
      });
      const n = baseNode("IMAGE", page, {
          name: tr("图片", "Image"),
          assetId: id,
          x: 80,
          y: 80,
          width: image.naturalWidth,
          height: image.naturalHeight,
          fill: "none",
        }),
        { id: nodeId, type, parentId, children, ...rest } = n;
      if (await mutate([{ op: "create", id: n.id, type, parentId, props: rest }]))
        setSelection([n.id]);
    });
  const editToken = (index, fromSelection = false) => {
    const token =
      index !== null
        ? doc.tokens[index]
        : fromSelection && selected?.type === "TEXT"
          ? {
              name: "",
              type: "typography",
              value: {
                fontFamily: selected.fontFamily || "Inter",
                fontSize: selected.fontSize || 16,
                fontWeight: selected.fontWeight || 400,
                lineHeight: selected.lineHeight || 1.2,
              },
            }
          : {
              name: "",
              type: "color",
              value:
                fromSelection && /^#[\da-f]{6}/i.test(selected?.fill) ? selected.fill : "#5267df",
            };
    setTokenDraft({ index, token });
    setModal("token");
  };
  const finishPen = async (closed = false) => {
    const points = penRef.current;
    if (points.length < 2) {
      setPenPoints([]);
      return;
    }
    const box = pathBox(penPath(points, closed)),
      n = baseNode("VECTOR", page, {
        ...box,
        name: tr("钢笔路径", "Pen path"),
        pathWidth: box.width,
        pathHeight: box.height,
        fill: closed ? "#bdc6ff" : "none",
        stroke: "#5267df",
        strokeWidth: 2,
      }),
      { id, type, parentId, children, ...props } = n;
    setPenPoints([]);
    if (await mutate([{ op: "create", id, type, parentId, props }])) {
      setSelection([id]);
      setTool("select");
      setVectorEdit(id);
    }
  };
  useEffect(() => {
    const key = (e) => {
      if (annotation) return;
      if (agentPicking && !modal) {
        if (e.key === "Escape") {
          e.preventDefault();
          setAgentPicking(false);
          setAgentHover(null);
        }
        return;
      }
      if (inputTarget(e) || modal || !docRef.current) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Enter" && penRef.current.length) {
        e.preventDefault();
        finishPen();
        return;
      }
      if (e.key === "Escape" && (penRef.current.length || vectorEdit)) {
        e.preventDefault();
        setPenPoints([]);
        setVectorEdit(null);
        setTool("select");
        return;
      }
      if (mod && e.key === "z") {
        e.preventDefault();
        mutate([], e.shiftKey ? "redo" : "undo");
        return;
      }
      if (mod && e.key === "d") {
        e.preventDefault();
        duplicate();
        return;
      }
      if (mod && e.key === "g") {
        e.preventDefault();
        if (e.shiftKey) ungroup();
        else group();
        return;
      }
      if (mod && e.key === "c") {
        clipboard.current = { doc: structuredClone(doc), ids: roots() };
        return;
      }
      if (["Delete", "Backspace"].includes(e.key)) {
        e.preventDefault();
        remove();
        return;
      }
      if (e.key === "Escape") {
        setSelection([]);
        setTool("select");
        return;
      }
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && selection.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        mutate(
          roots().map((id) => ({
            op: "update",
            id,
            props: {
              x:
                doc.nodes[id].x +
                (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0),
              y: doc.nodes[id].y + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0),
            },
          })),
        );
        return;
      }
      const map: Record<string, any> = {
        v: "select",
        h: "hand",
        f: "FRAME",
        r: "RECTANGLE",
        o: "ELLIPSE",
        t: "TEXT",
        l: "LINE",
        p: "VECTOR",
      };
      if (!mod && map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
      if (e.key === "1" && e.shiftKey) {
        e.preventDefault();
        fit();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [doc, page, selection, modal, agentPicking, annotation]);
  useEffect(() => {
    const copy = (e) => {
      if (inputTarget(e) || modal || !docRef.current || !selection.length) return;
      const payload: Record<string, any> = { doc: docRef.current, ids: roots() };
      e.preventDefault();
      e.clipboardData.setData("application/x-lumo-design", JSON.stringify(payload));
      e.clipboardData.setData("text/plain", "Lumo Design selection");
      clipboard.current = payload;
    };
    const paste = (e) => {
      if (inputTarget(e) || modal || !docRef.current) return;
      const data = e.clipboardData,
        raw = data.getData("application/x-lumo-design"),
        text = data.getData("text/plain"),
        html = data.getData("text/html");
      e.preventDefault();
      safe(async () => {
        if (raw || (text === "Lumo Design selection" && clipboard.current)) {
          if (raw.length > 32 * 1024 * 1024)
            throw Error(tr("剪贴板设计数据过大", "The design on the clipboard is too large."));
          const payload = raw ? JSON.parse(raw) : clipboard.current,
            source: Record<string, any> = {
              ...payload.doc,
              pageIds: ["clipboard"],
              nodes: {
                ...payload.doc.nodes,
                clipboard: { id: "clipboard", type: "PAGE", children: payload.ids },
              },
            };
          await placeImported(source);
          return;
        }
        if (data.files.length) {
          const imported = await importFile(data.files[0]);
          await placeImported(imported);
          setNotice(tr("已粘贴图片或设计文件", "Pasted image or design file."));
          return;
        }
        const svg = /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)
          ? text
          : html
            ? new DOMParser().parseFromString(html, "text/html").querySelector("svg")?.outerHTML
            : null;
        if (svg) {
          await placeImported(importSvg(svg, tr("剪贴板 SVG", "Clipboard SVG")));
          setNotice(tr("已粘贴为可编辑 SVG 图层", "Pasted as editable SVG layers."));
          return;
        }
        if (/figmeta|figma|fig-kiwi/i.test(html)) {
          setNotice(
            tr(
              "Figma 原生剪贴板使用专有数据，此次未导入。可在 Figma 中复制为 SVG 后直接粘贴，或从管理台导入 .fig 文件。",
              "Figma’s native clipboard data cannot be imported directly. Copy as SVG from Figma and paste it here, or import a .fig file from Projects.",
            ),
          );
          return;
        }
        if (text.trim()) {
          const n = baseNode("TEXT", page, {
              name: tr("粘贴文字", "Pasted text"),
              text: text.slice(0, 50000),
              fontSize: 24,
              width: 360,
              height: 80,
              x: 80,
              y: 80,
              fill: "#182231",
            }),
            { id, type, parentId, children, ...props } = n;
          if (await mutate([{ op: "create", id, type, parentId, props }])) setSelection([id]);
          return;
        }
        setNotice(
          tr(
            "剪贴板中没有可导入的设计。支持 SVG、图片、文字及 Design 图层。",
            "No supported design content on the clipboard. You can paste SVG, images, text, or Design layers.",
          ),
        );
      });
    };
    window.addEventListener("copy", copy);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("copy", copy);
      window.removeEventListener("paste", paste);
    };
  }, [doc, page, selection, modal]);
  useEffect(() => {
    if (vectorEdit && !selection.includes(vectorEdit)) setVectorEdit(null);
  }, [selection, vectorEdit]);
  useEffect(() => {
    if (tool !== "VECTOR") setPenPoints([]);
  }, [tool]);
  const importDesign = async (file) => {
    if (!file) return;
    setBusy(true);
    await safe(async () => {
      const imported = await importFile(file);
      let created;
      if (docRef.current) {
        created = await placeImported(imported);
        if (created) setModal("");
      } else created = await create(imported);
      if (created) setNotice(tr("已导入 {0}", "Imported {0}", file.name));
    });
    setBusy(false);
  };
  const exportDesign = async (format, scope = exportScope) =>
    safe(async () => {
      setBusy(true);
      try {
        let bytes,
          mime = "application/octet-stream",
          extension = format;
        const current = docRef.current;
        const imageFormat = format === "png" || format === "svg";
        const ids =
          imageFormat && scope === "selection"
            ? selection.filter((id) => current.nodes[id])
            : undefined;
        if (ids && !ids.length)
          throw Error(tr("请先选择要导出的画框或图层", "Select a frame or layer to export."));
        let outputDetail = "";
        if (format === "fig") bytes = await exportFig(current);
        else if (format === "sketch") bytes = exportSketch(current);
        else if (format === "svg") {
          bytes = encoder.encode(exportSvg(current, page, { ids }));
          mime = "image/svg+xml";
        } else if (format === "tokens.json") {
          bytes = encoder.encode(JSON.stringify(exportTokens(current.tokens), null, 2));
          mime = "application/json";
        } else if (format === "png") {
          const source = exportSvg(current, page, { ids });
          const box = source
            .match(/viewBox="([^"]+)"/)[1]
            .split(" ")
            .map(Number);
          const size = imageExportSize(box[2], box[3]);
          const svg = exportSvg(current, page, { ids, width: size.width, height: size.height });
          outputDetail = ` · ${size.width} × ${size.height}${size.scale < 1 ? tr(" · 已按比例缩小", " · Scaled down") : ""}`;
          const image = new Image();
          await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () =>
              reject(Error(tr("预览图片生成失败", "Could not render the preview image.")));
            image.src = "data:image/svg+xml;base64," + bytesBase64(encoder.encode(svg));
          });
          const c = document.createElement("canvas");
          c.width = size.width;
          c.height = size.height;
          c.getContext("2d").drawImage(image, 0, 0);
          const blob = await new Promise<Blob>((resolve) => c.toBlob(resolve, "image/png"));
          if (!blob) throw Error(tr("PNG 编码失败", "Could not encode the PNG."));
          bytes = new Uint8Array(await blob.arrayBuffer());
          mime = "image/png";
        } else {
          extension = "design";
          bytes = encoder.encode(JSON.stringify(current, null, 2));
          mime = "application/json";
        }
        const result = await api("export", {
          name:
            (
              current.name +
              (ids
                ? "-" +
                  (ids.length === 1
                    ? current.nodes[ids[0]].name
                    : tr("所选图层", "Selected layers"))
                : "")
            ).replace(/[\\/:*?"<>|]/g, "_") +
            "." +
            extension,
          data: bytesBase64(bytes),
          mime,
        });
        if (result?.saved) {
          setNotice(tr("设计文件已导出", "Design exported") + outputDetail);
          setModal("");
        }
      } finally {
        setBusy(false);
      }
    });
  const startAnnotation = () => {
    if (annotation) {
      setAnnotation(null);
      return;
    }
    if (pending.current || dirty || failed.current || pointer.current || penRef.current.length) {
      setError(
        tr(
          "请先完成当前编辑，再圈画设计稿",
          "Finish the current edit before annotating the design.",
        ),
      );
      return;
    }
    const svg = sceneSvg.current;
    if (!svg || !canvas.current) return;
    const { width, height } = svg.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const snapshot = svg.cloneNode(true);
    snapshot
      .querySelectorAll(
        ".selection-outline, [data-resize-node], [data-agent-pick-outline], .vector-handles, .pen-preview, .marquee-selection",
      )
      .forEach((node) => node.remove());
    snapshot.setAttribute("width", Math.ceil(width));
    snapshot.setAttribute("height", Math.ceil(height));
    snapshot.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    background.setAttribute("width", "100%");
    background.setAttribute("height", "100%");
    background.setAttribute("fill", getComputedStyle(canvas.current).backgroundColor);
    snapshot.prepend(background);
    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(snapshot)], {
        type: "image/svg+xml;charset=utf-8",
      }),
    );
    setAgentPicking(false);
    setAgentHover(null);
    setAnnotation(url);
  };
  useEffect(
    () => () => {
      if (annotation) URL.revokeObjectURL(annotation);
    },
    [annotation],
  );
  const startAgentPicker = () => {
    if (agentPicking) {
      setAgentPicking(false);
      setAgentHover(null);
      return;
    }
    if (pending.current || dirty || failed.current || pointer.current || penRef.current.length) {
      setError(
        tr(
          "请先完成当前编辑并核对保存结果，再选择内容交给 Agent",
          "Finish editing and confirm the save before choosing content to share with the agent.",
        ),
      );
      return;
    }
    setTool("select");
    setVectorEdit(null);
    setAgentPicking(true);
    setAgentHover(null);
    setTab("layers");
    canvas.current?.focus();
  };
  const referenceDocument = () =>
    safe(async () => {
      if (!doc || attaching.current) return;
      attaching.current = true;
      setAgentAttaching(true);
      try {
        await lumo.invoke("composer.write", {
          mode: "append",
          references: [{ sourceId: "documents", itemId: doc.id }],
        });
        setNotice(
          tr("已将「{0}」引用到当前会话", "Added a reference to “{0}” in this chat.", doc.name),
        );
      } finally {
        attaching.current = false;
        setAgentAttaching(false);
      }
    });
  const attach = async (targetId) =>
    safe(async () => {
      if (attaching.current) return;
      if (pending.current || dirty || failed.current)
        throw Error(
          tr(
            "请先完成当前修改并核对保存结果，再发送给 Agent",
            "Finish editing and confirm the save before sending to the agent.",
          ),
        );
      const target = doc.nodes[targetId];
      if (!target)
        throw Error(
          tr("选择的设计内容已变化，请重新选择", "The design selection changed. Select it again."),
        );
      const attachStartedAt = performance.now();
      attaching.current = true;
      setAgentAttaching(true);
      setAgentPicking(false);
      setAgentHover(null);
      const label = `${doc.name} · ${target.name}`;
      try {
        await lumo.invoke("agent.attachContext", {
          compose: true,
          label,
          scope: { fileKey: doc.id, nodeId: target.id, projectId: doc.id, access: "write" },
          dataKey: "studio:" + doc.id,
        });

        setSelection(target.type === "PAGE" ? [] : [target.id]);
        setNotice(
          tr(
            "已将「{0}」加入当前会话，请在聊天中描述要做的设计修改",
            "Added “{0}” to this chat. Describe the design changes you want to make.",
            target.name,
          ),
        );
      } finally {
        performance.measure("lumo.design-reference.roundtrip", { start: attachStartedAt });
        attaching.current = false;
        setAgentAttaching(false);
      }
    });
  const point = (e) => {
    const r = canvas.current.getBoundingClientRect();
    const { zoom, pan } = cameraRef.current;
    return {
      x: (e.clientX - r.left - pan.x) / zoom,
      y: (e.clientY - r.top - pan.y) / zoom,
    };
  };
  const begin = (e, id, resize = false) => {
    if ((e.button !== 0 && e.button !== 1) || pending.current || agentPicking || attaching.current)
      return;
    e.preventDefault();
    e.stopPropagation();
    const { zoom, pan } = cameraRef.current;
    const p = point(e);
    let mode = "move",
      ids = selection.includes(id) ? selection : [id];
    if (tool === "hand" || e.button === 1) mode = "pan";
    else if (tool === "VECTOR") {
      const points = penRef.current;
      if (points.length > 2 && Math.hypot(p.x - points[0].x, p.y - points[0].y) * zoom < 10) {
        finishPen(true);
        return;
      }
      const next: any[] = [...points, { x: p.x, y: p.y, hx: 0, hy: 0 }];
      setPenPoints(next);
      pointer.current = { mode: "pen", p, points: next };
      canvas.current.setPointerCapture(e.pointerId);
      return;
    } else if (tool !== "select") {
      insert(tool, p);
      return;
    } else if (
      !id ||
      (!resize &&
        !e.shiftKey &&
        !selection.includes(id) &&
        ["FRAME", "GROUP", "COMPONENT"].includes(doc.nodes[id]?.type))
    ) {
      mode = "marquee";
      if (!e.shiftKey) setSelection([]);
    } else {
      if (e.shiftKey) {
        ids = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
        setSelection(ids);
        return;
      }
      if (doc.nodes[id].locked) return;
      setSelection([...ids]);
    }
    if (resize) mode = "resize";
    const start: Record<string, any> = {
      mode,
      p,
      client: { x: e.clientX, y: e.clientY },
      pan: { ...pan },
      doc: docRef.current,
      ids,
      zoom,
      end: p,
      scope: mode === "marquee" ? id : null,
      baseSelection: e.shiftKey ? selection : [],
    };
    pointer.current = start;
    preview.current = null;
    setGesture(start);
    canvas.current.setPointerCapture(e.pointerId);
  };
  const move = (e) => {
    const g = pointer.current;
    if (!g) return;
    if (g.mode === "pen") {
      const p = point(e),
        next = g.points.map((v, i) =>
          i === g.points.length - 1 ? { ...v, hx: p.x - g.p.x, hy: p.y - g.p.y } : v,
        );
      if (
        Math.hypot(
          e.clientX - (g.p.x * zoom + pan.x + canvas.current.getBoundingClientRect().left),
          e.clientY - (g.p.y * zoom + pan.y + canvas.current.getBoundingClientRect().top),
        ) > 4
      )
        setPenPoints(next);
      return;
    }
    if (g.mode === "marquee") {
      const end = point(e);
      g.moved = Math.hypot(e.clientX - g.client.x, e.clientY - g.client.y) > 3;
      setGesture({ ...g, end });
      if (Math.hypot(e.clientX - g.client.x, e.clientY - g.client.y) > 3)
        setSelection([
          ...new Set([...g.baseSelection, ...marqueeNodes(g.doc, page, g.p, end, g.scope)]),
        ]);
      return;
    }
    if (g.mode === "path") {
      const n = g.doc.nodes[g.id],
        p = localPoint(g.doc, g.id, point(e)),
        path = movePathHandle(n.path, g.index, g.offset, {
          x: (p.x * (n.pathWidth || n.width)) / n.width,
          y: (p.y * (n.pathHeight || n.height)) / n.height,
        });
      const next: Record<string, any> = {
        ...g.doc,
        nodes: { ...g.doc.nodes, [g.id]: { ...n, path } },
      };
      queuePreview(next);
      return;
    }
    const dx = (e.clientX - g.client.x) / g.zoom,
      dy = (e.clientY - g.client.y) / g.zoom;
    if (g.mode === "pan") {
      setPan({
        x: g.pan.x + e.clientX - g.client.x,
        y: g.pan.y + e.clientY - g.client.y,
      });
      return;
    }
    if (!g.moved && Math.hypot(dx, dy) * g.zoom < 3) return;
    g.moved = true;
    const next: Record<string, any> = { ...g.doc, nodes: { ...g.doc.nodes } };
    for (const id of g.ids) {
      const n: Record<string, any> = { ...g.doc.nodes[id] };
      next.nodes[id] = n;
      let ancestor = g.mode === "resize" ? n : g.doc.nodes[n.parentId],
        angle = 0;
      while (ancestor) {
        angle += ancestor.rotation || 0;
        ancestor = g.doc.nodes[ancestor.parentId];
      }
      const rad = (angle * Math.PI) / 180,
        lx = dx * Math.cos(rad) + dy * Math.sin(rad),
        ly = -dx * Math.sin(rad) + dy * Math.cos(rad);
      if (g.mode === "resize") {
        n.width = Math.max(1, g.doc.nodes[id].width + lx);
        n.height = Math.max(1, g.doc.nodes[id].height + ly);
      } else {
        n.x = Math.round(g.doc.nodes[id].x + lx);
        n.y = Math.round(g.doc.nodes[id].y + ly);
      }
    }
    queuePreview(next);
  };
  function queuePreview(next) {
    preview.current = next;
    setDirty(true);
    if (!previewFrame.current)
      previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = 0;
        if (preview.current) setDoc(preview.current);
      });
  }
  const end = async () => {
    const g = pointer.current;
    if (!g) return;
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = 0;
    pointer.current = null;
    setGesture(null);
    if (g.mode === "pen") return;
    if (g.mode === "marquee") {
      // A click on a frame selects it; dragging its empty area selects children.
      if (g.scope && !g.moved) setSelection([g.scope]);
      return;
    }
    if (g.mode === "pan") return;
    const latest = preview.current || g.doc;
    setDoc(latest);
    preview.current = null;
    docRef.current = g.doc;
    const ops =
      g.mode === "path"
        ? [{ op: "update", id: g.id, props: { path: latest.nodes[g.id].path } }]
        : g.ids.map((id) => ({
            op: "update",
            id,
            props:
              g.mode === "resize"
                ? { width: latest.nodes[id].width, height: latest.nodes[id].height }
                : { x: latest.nodes[id].x, y: latest.nodes[id].y },
          }));
    if (ops.some((op) => Object.entries(op.props).some(([k, v]) => g.doc.nodes[op.id][k] !== v))) {
      const result = await mutate(ops);
      if (!result) {
        setDoc(g.doc);
        setDirty(false);
      }
    } else {
      accept(g.doc);
    }
  };
  canvasActions.current = { begin, attach, update, selection, tool };
  const layer = (id, depth = 0) => {
    const n = doc.nodes[id],
      Icon = kindIcons[n.type] || Square;
    const children = collapsedNodes.has(id) ? [] : n.children.map((c) => layer(c, depth + 1));
    const key: any[] = [
      locale,
      depth,
      selection.includes(id),
      agentPicking,
      agentPicking && agentHover === id,
      collapsedNodes.has(id),
      ...children,
    ];
    const cached = layerCache.current.get(n);
    if (cached && sameElements(cached.key, key)) return cached.element;
    const element = (
      <React.Fragment key={id}>
        <div
          className={`layer ${selection.includes(id) ? "selected" : ""} ${agentPicking && agentHover === id ? "agent-pick-layer" : ""}`}
          data-layer-id={id}
          style={{ paddingLeft: 12 + depth * 14 }}
          onPointerEnter={() => agentPicking && setAgentHover(id)}
          onPointerLeave={() => agentPicking && setAgentHover(null)}
        >
          {n.children.length > 0 ? (
            <UiButton
              className="layer-disclosure"
              aria-label={`${collapsedNodes.has(id) ? tr("展开", "Expand") : tr("折叠", "Collapse")} ${n.name}`}
              aria-expanded={!collapsedNodes.has(id)}
              onClick={() =>
                setCollapsedNodes((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
            >
              {collapsedNodes.has(id) ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
            </UiButton>
          ) : (
            <span className="layer-disclosure" />
          )}
          <UiButton
            className="layer-name"
            onClick={(e) => {
              if (agentPicking) {
                canvasActions.current.attach(id);
                return;
              }
              setSelection(
                e.shiftKey ? [...new Set([...canvasActions.current.selection, id])] : [id],
              );
            }}
          >
            <Icon size={13} />
            <span>{n.name}</span>
          </UiButton>
          <Button
            icon={n.visible === false ? EyeOff : Eye}
            label={`${n.visible === false ? tr("显示", "Show") : tr("隐藏", "Hide")} ${n.name}`}
            onClick={() => canvasActions.current.update(id, { visible: n.visible === false })}
          />
          <Button
            icon={n.locked ? LockKeyhole : Unlock}
            label={`${n.locked ? tr("解锁", "Unlock") : tr("锁定", "Lock")} ${n.name}`}
            onClick={() => canvasActions.current.update(id, { locked: !n.locked })}
          />
        </div>
        {children}
      </React.Fragment>
    );
    layerCache.current.set(n, { key, element });
    return element;
  };
  const shape = (id) => {
    const n = doc.nodes[id];
    if (n.visible === false) return null;
    const children = n.children.map(shape);
    const selected = selection.includes(id);
    const hovered = agentPicking && agentHover === id;
    const key: any[] = [
      locale,
      selected,
      agentPicking,
      hovered,
      vectorEdit === id,
      selected || hovered || vectorEdit === id ? zoom : 1,
      doc.assets?.[n.assetId],
      ...children,
    ];
    const cached = shapeCache.current.get(n);
    if (cached && sameElements(cached.key, key)) return cached.element;
    const props: Record<string, any> = {
      fill: n.fill || "none",
      stroke: n.stroke || "none",
      strokeWidth: n.strokeWidth || 0,
    };
    let visual;
    if (n.type === "TEXT")
      visual = (
        <text
          {...props}
          fontFamily={canvasFontFamily(n.fontFamily)}
          fontSize={n.fontSize || 16}
          fontWeight={n.fontWeight || 400}
        >
          {textLines(n).map((line, i) => (
            <tspan
              key={i}
              x={n.textAlign === "center" ? n.width / 2 : n.textAlign === "right" ? n.width : 0}
              textAnchor={
                n.textAlign === "center" ? "middle" : n.textAlign === "right" ? "end" : "start"
              }
              y={(n.fontSize || 16) * (1 + i * (n.lineHeight || 1.2))}
            >
              {line}
            </tspan>
          ))}
        </text>
      );
    else if (n.type === "ELLIPSE")
      visual = (
        <ellipse {...props} cx={n.width / 2} cy={n.height / 2} rx={n.width / 2} ry={n.height / 2} />
      );
    else if (n.type === "LINE") visual = <line {...props} x2={n.width} y2={n.height} />;
    else if (n.type === "VECTOR" && n.path)
      visual = (
        <path
          {...props}
          transform={`scale(${n.width / (n.pathWidth || n.width || 1)} ${n.height / (n.pathHeight || n.height || 1)})`}
          d={n.path}
        />
      );
    else if (n.assetId && doc.assets?.[n.assetId]) {
      const a = doc.assets[n.assetId];
      visual = /^image\/(png|jpeg|webp|gif)$/.test(a.mime) ? (
        <image
          width={n.width}
          height={n.height}
          href={`data:${a.mime};base64,${a.data}`}
          preserveAspectRatio="xMidYMid slice"
        />
      ) : null;
    } else visual = <rect {...props} width={n.width} height={n.height} rx={n.radius || 0} />;
    const element = (
      <g
        key={id}
        data-node-id={id}
        aria-label={n.name}
        transform={`translate(${n.x} ${n.y}) rotate(${n.rotation || 0} ${n.width / 2} ${n.height / 2})`}
        opacity={n.opacity ?? 1}
        onPointerDown={(e) => canvasActions.current.begin(e, id)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (agentPicking || attaching.current || canvasActions.current.tool !== "select") return;
          if (n.type === "VECTOR") {
            setSelection([id]);
            setVectorEdit(id);
            return;
          }
          if (n.type === "TEXT") {
            setSelection([id]);
            setRight(true);
            document.getElementById("node-text")?.focus();
          }
        }}
      >
        <rect width={n.width} height={Math.max(1, n.height)} fill="transparent" stroke="none" />
        {visual}
        {n.clip && (
          <defs>
            <clipPath id={"clip-" + id.replace(/[^\w-]/g, "_")}>
              <rect width={n.width} height={n.height} rx={n.radius || 0} />
            </clipPath>
          </defs>
        )}
        <g clipPath={n.clip ? `url(#clip-${id.replace(/[^\w-]/g, "_")})` : undefined}>{children}</g>
        {agentPicking && agentHover === id && (
          <rect
            data-agent-pick-outline={id}
            width={n.width}
            height={Math.max(1, n.height)}
            fill="var(--design-selection)"
            fillOpacity="0.08"
            stroke="var(--design-selection)"
            strokeWidth={2 / zoom}
            pointerEvents="none"
          />
        )}
        {selected && !agentPicking && (
          <>
            <rect
              className="selection-outline"
              width={n.width}
              height={Math.max(1, n.height)}
              fill="none"
              stroke="var(--design-selection)"
              strokeWidth={1.5 / zoom}
              pointerEvents="none"
            />
            <rect
              data-resize-node={id}
              x={n.width - 4 / zoom}
              y={n.height - 4 / zoom}
              width={8 / zoom}
              height={8 / zoom}
              fill="white"
              stroke="var(--design-selection)"
              strokeWidth={1 / zoom}
              style={{ cursor: "nwse-resize" }}
              onPointerDown={(e) => canvasActions.current.begin(e, id, true)}
            />
          </>
        )}
        {vectorEdit === id &&
          n.type === "VECTOR" &&
          (() => {
            let handles;
            try {
              handles = pathHandles(n.path).handles;
            } catch {
              return null;
            }
            const sx = n.width / (n.pathWidth || n.width || 1),
              sy = n.height / (n.pathHeight || n.height || 1);
            return (
              <g className="vector-handles">
                {handles.map((h, i) => (
                  <g key={i}>
                    {h.kind === "control" && h.anchor && (
                      <line
                        x1={h.x * sx}
                        y1={h.y * sy}
                        x2={h.anchor.x * sx}
                        y2={h.anchor.y * sy}
                        stroke="var(--design-selection)"
                        strokeWidth={1 / zoom}
                        pointerEvents="none"
                      />
                    )}
                    <circle
                      data-path-handle={`${id}-${h.index}-${h.offset}`}
                      aria-label={
                        h.kind === "control"
                          ? tr("曲线控制点", "Curve control point")
                          : tr("路径锚点", "Path anchor")
                      }
                      cx={h.x * sx}
                      cy={h.y * sy}
                      r={(h.kind === "control" ? 3 : 4) / zoom}
                      fill={h.kind === "control" ? "var(--design-selection)" : "white"}
                      stroke="var(--design-selection)"
                      strokeWidth={1.5 / zoom}
                      style={{ cursor: "move" }}
                      onPointerDown={(e) => {
                        if (n.locked || pending.current) return;
                        e.preventDefault();
                        e.stopPropagation();
                        pointer.current = {
                          mode: "path",
                          doc: docRef.current,
                          id,
                          index: h.index,
                          offset: h.offset,
                        };
                        canvas.current.setPointerCapture(e.pointerId);
                      }}
                    />
                  </g>
                ))}
              </g>
            );
          })()}
      </g>
    );
    shapeCache.current.set(n, { key, element });
    return element;
  };
  const scene = useMemo(
    () => currentPage?.children.map(shape),
    [doc, page, selection, agentPicking, agentHover, vectorEdit, zoom, locale],
  );
  const layers = useMemo(
    () => currentPage?.children.map((id) => layer(id)),
    [doc, page, selection, collapsedNodes, agentPicking, agentHover, locale],
  );
  const field = (label, key, type = "number") => (
    <Property
      key={`${selected.id}-${key}`}
      label={label}
      value={
        selected[key] ??
        (key.startsWith("padding")
          ? (selected.padding ?? 0)
          : type === "number"
            ? key.startsWith("max")
              ? 10000000
              : 0
            : "")
      }
      type={type}
      onChange={(value) => update(selected.id, { [key]: value })}
    />
  );
  return (
    <div ref={studio} className="design-studio" data-modal={modal} data-project-id={doc?.id || ""}>
      <Input
        ref={fileInput}
        type="file"
        accept=".fig,.sketch,.design,.json,.svg,.png,.jpg,.jpeg,.webp"
        hidden
        onChange={(e) => {
          const f = e.target.files[0];
          e.target.value = "";
          importDesign(f);
        }}
      />
      <Input
        ref={assetInput}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(e) => {
          const file = e.target.files[0];
          e.target.value = "";
          if (file) safe(async () => placeImported(await importFile(file)));
        }}
      />
      <Input
        ref={tokensInput}
        type="file"
        accept=".json"
        hidden
        onChange={(e) => {
          const f = e.target.files[0];
          e.target.value = "";
          if (f)
            safe(async () => {
              const values = importTokens(JSON.parse(await f.text()));
              await mutate([{ op: "tokens", tokens: values }]);
              setNotice(tr("已导入 {0} 个设计令牌", "Design tokens imported: {0}", values.length));
            });
        }}
      />
      {doc && (
        <header className="studio-header">
          {doc && (
            <Button
              icon={ArrowLeft}
              label={tr("返回项目管理台", "Back to projects")}
              className="design-home-back"
              onClick={home}
            />
          )}
          <div className="studio-brand">
            <span className="brand-mark">
              <Layers size={17} />
            </span>
            <strong>
              Design<span>{tr("设计工作台", "Workspace")}</span>
            </strong>
          </div>
          <div className="project-title">
            {doc && <span className="project-name">{doc.name}</span>}
            {doc && (
              <span className="save-indicator" role="status">
                {busy ? (
                  <>
                    <LoaderCircle size={12} className="spin" />
                    {tr("保存中", "Saving")}
                  </>
                ) : dirty ? (
                  tr("正在编辑", "Editing")
                ) : (
                  <>
                    <Check size={12} />
                    {tr("已保存 · v", "Saved · v")}
                    {doc.revision}
                  </>
                )}
              </span>
            )}
          </div>
          <div className="header-actions">
            {delivery && doc && delivery.projectId === doc.id && (
              <Button
                icon={FolderOpen}
                label={tr("在文件夹中显示", "Show in folder")}
                onClick={() => safe(() => lumo.invoke("artifact.reveal"))}
              />
            )}
            {delivery?.projectId === doc?.id && delivery && (
              <Button
                icon={FilePlus2}
                label={tr("将设计稿添加到会话", "Add design to chat")}
                onClick={addDelivery}
              />
            )}
            <Button
              className="design-import-button"
              icon={Upload}
              label={tr("导入设计稿", "Import design")}
              onClick={() => setModal("import")}
            />
            {doc && (
              <>
                <details
                  className="design-agent-menu"
                  onClick={(event) => {
                    if ((event.target as Element).closest("button"))
                      event.currentTarget.open = false;
                  }}
                >
                  <summary>
                    <Sparkles size={14} />
                    {tr("交给 Agent", "Share with agent")}
                    <ChevronDown size={12} />
                  </summary>
                  <div>
                    <Button
                      icon={Link2}
                      label={tr(
                        "引用整份设计稿到对话",
                        "Add the entire design as a chat reference",
                      )}
                      disabled={agentAttaching || dirty || !!annotation || agentPicking}
                      onClick={referenceDocument}
                    >
                      {tr("整份设计稿", "Entire design")}
                    </Button>
                    <Button
                      icon={MousePointer2}
                      label={
                        agentPicking
                          ? tr("取消选择 · Esc", "Cancel selection · Esc")
                          : tr("选择页面或节点加入对话", "Select a page or layer to add to chat")
                      }
                      active={agentPicking}
                      disabled={agentAttaching || !!annotation}
                      onClick={startAgentPicker}
                    >
                      {tr("选择页面或图层", "Select page or layer")}
                    </Button>
                    <Button
                      icon={Pencil}
                      label={tr("圈画设计稿并提问", "Annotate the design and ask a question")}
                      active={!!annotation}
                      disabled={agentAttaching}
                      onClick={startAnnotation}
                    >
                      {tr("圈画并提问", "Annotate and ask")}
                    </Button>
                  </div>
                </details>
                <Button
                  icon={Download}
                  label={tr("导出设计稿", "Export design")}
                  className="primary design-export-button"
                  onClick={() => {
                    setExportScope(selection.length ? "selection" : "page");
                    setModal("export");
                  }}
                >
                  {tr("导出", "Export")}
                </Button>
              </>
            )}
          </div>
        </header>
      )}
      {!(doc && (failed.current || revisionError)) && <MessageFeedback>{error}</MessageFeedback>}
      <MessageNotice content={notice} onClose={() => setNotice("")} />
      {doc && (failed.current || revisionError) && (
        <div className="save-recovery">
          <span role={error ? "alert" : "status"}>
            {error ||
              tr(
                "本次保存尚未核对，请处理后继续编辑。",
                "Confirm the pending save before continuing to edit.",
              )}
          </span>
          {!revisionError && (
            <Button disabled={busy} onClick={() => mutate([], "apply", true)}>
              {tr("重试原请求", "Retry original request")}
            </Button>
          )}
          <Button disabled={busy} onClick={() => open(doc.id)}>
            {tr("读取最新版本", "Load latest version")}
          </Button>
        </div>
      )}
      {!doc && openingDelivery ? (
        <main
          className="studio-home"
          role="status"
          aria-label={tr("正在打开交付设计稿", "Opening delivered design")}
        >
          <LoaderCircle size={24} />
          <p>{tr("正在打开设计稿…", "Opening design…")}</p>
        </main>
      ) : !doc ? (
        <main className="studio-home">
          <h1>{tr("把想法放上画布。", "Bring your ideas to life.")}</h1>
          <p>
            {tr("从空白开始，或导入已有作品。", "Start from scratch or import existing work.")}
            <br />
            {tr("在 Lumo 中与 Agent 一起完成设计。", "Design with your agent in Lumo.")}
          </p>
          <div className="home-create">
            <UiButton
              aria-label={tr("新建设计项目", "New design project")}
              onClick={() => setModal("new")}
            >
              <FilePlus2 size={25} />
              <strong>{tr("新建设计项目", "New design project")}</strong>
              <span>{tr("自由画布、图层与设计系统", "Canvas, layers, and design system")}</span>
            </UiButton>
            <UiButton onClick={() => setModal("import")}>
              <Upload size={25} />
              <strong>{tr("导入已有设计", "Import an existing design")}</strong>
              <span>{tr("Figma · Sketch · SVG · 图片", "Figma · Sketch · SVG · Images")}</span>
            </UiButton>
          </div>
          <section
            className="project-manager"
            aria-label={tr("所有设计项目", "All design projects")}
          >
            <header>
              <h2>
                {tr("所有设计稿 ", "All designs ")}
                <small>{projects.length}</small>
              </h2>
              <SearchInput
                className="project-search"
                aria-label={tr("搜索设计稿", "Search designs")}
                placeholder={tr("搜索设计稿…", "Search designs…")}
                value={projectQuery}
                onChange={(e) => setProjectQuery(e.target.value)}
              />
            </header>
            <div className="project-grid">
              {projects
                .filter((p) =>
                  p.name.toLocaleLowerCase().includes(projectQuery.toLocaleLowerCase()),
                )
                .map((p) => (
                  <article className="project-card" key={p.id}>
                    <UiButton
                      className="project-open"
                      aria-label={tr("打开设计稿 ", "Open design ") + p.name}
                      onClick={() => open(p.id)}
                    >
                      <div className="project-preview">
                        <ProjectPreview project={p} />
                        <span>{pageCountLabel(p.pageCount)}</span>
                      </div>
                      <strong>{p.name}</strong>
                      <small>
                        {pageCountLabel(p.pageCount)} · v{p.revision}
                        {p.updatedAt
                          ? " · " + new Date(p.updatedAt).toLocaleDateString(locale)
                          : ""}
                      </small>
                    </UiButton>
                    <Button
                      icon={Trash2}
                      className="project-remove"
                      label={tr("移除设计稿 ", "Remove design ") + p.name}
                      onClick={() => {
                        setDeleting(p);
                        setModal("delete");
                      }}
                    />
                  </article>
                ))}
            </div>
            {!projects.length && (
              <Empty
                image={<Frame />}
                title={tr("从第一份设计开始", "Start your first design")}
                description={tr(
                  "新建项目，或导入已有设计。",
                  "Create a project or import an existing design.",
                )}
              />
            )}
            {!!projects.length &&
              !projects.some((p) =>
                p.name.toLocaleLowerCase().includes(projectQuery.toLocaleLowerCase()),
              ) && (
                <Empty
                  image={<Search />}
                  title={tr("没有找到匹配的设计稿", "No matching designs")}
                  size="compact"
                  description={tr("试试其他名称。", "Try a different name.")}
                />
              )}
          </section>
          <small className="home-local">
            {tr(
              "项目保存在本机 · 无需连接 Figma 即可开始",
              "Projects are stored on this device. Start without connecting to Figma.",
            )}
          </small>
        </main>
      ) : (
        <>
          <div
            className={`studio-body ${left ? "with-layers" : ""} ${right ? "with-inspector" : ""}`}
            style={{
              "--design-left-width": leftWidth + "px",
              "--design-right-width": rightWidth + "px",
            }}
          >
            {left && (
              <aside className="layers-panel">
                <div className="sidebar-tabs">
                  <Button
                    className="design-pane-toggle"
                    icon={PanelLeftClose}
                    label={tr("显示或隐藏图层面板", "Toggle layers panel")}
                    onClick={() => setLeft(false)}
                  />
                  {(
                    [
                      ["layers", tr("图层", "Layers"), Layers],
                      ["assets", tr("资源", "Assets"), Component],
                      ["tokens", tr("设计系统", "Design system"), Palette],
                    ] as const
                  ).map(([id, label, Icon]) => (
                    <UiButton
                      key={id}
                      aria-pressed={tab === id}
                      className={tab === id ? "active" : ""}
                      onClick={() => setTab(id)}
                    >
                      <Icon size={13} />
                      {label}
                    </UiButton>
                  ))}
                </div>
                {tab === "layers" ? (
                  <>
                    <section className="pages-list">
                      <header>
                        <strong>{tr("页面", "Page")}</strong>
                        <Button
                          icon={Plus}
                          label={tr("添加页面", "Add page")}
                          onClick={async () => {
                            const n = baseNode("PAGE", null, {
                              name: tr("页面 {0}", "Page {0}", doc.pageIds.length + 1),
                            });
                            const { id, type, parentId, children, ...props } = n;
                            if (await mutate([{ op: "create", id, type, props }])) setPage(id);
                          }}
                        />
                      </header>
                      {doc.pageIds.map((id) => (
                        <UiButton
                          key={id}
                          className={`page-item ${page === id ? "active" : ""}`}
                          onClick={() => {
                            if (agentPicking) {
                              attach(id);
                              return;
                            }
                            setPage(id);
                            setSelection([]);
                          }}
                          onPointerEnter={() => agentPicking && setAgentHover(id)}
                          onPointerLeave={() => agentPicking && setAgentHover(null)}
                        >
                          <Layers size={13} />
                          <span>{doc.nodes[id].name}</span>
                          {page === id && <Check size={13} />}
                        </UiButton>
                      ))}
                    </section>
                    <section className="layer-tree" ref={layerTree}>
                      <header>
                        <strong>{tr("图层", "Layers")}</strong>
                        <span>{Object.keys(doc.nodes).length - doc.pageIds.length}</span>
                      </header>
                      {layers}
                      {!currentPage?.children.length && (
                        <div className="layers-empty">
                          <Button
                            icon={Frame}
                            label={tr("添加画框 · F", "Add frame · F")}
                            onClick={() => insert("FRAME")}
                          >
                            {tr("添加画框 ", "Add frame ")}
                            <kbd>F</kbd>
                          </Button>
                        </div>
                      )}
                    </section>
                  </>
                ) : tab === "tokens" ? (
                  <TokenPanel
                    doc={doc}
                    selected={selected}
                    selection={selection}
                    target={tokenTarget}
                    setTarget={setTokenTarget}
                    onImport={() => tokensInput.current.click()}
                    onEdit={editToken}
                    onRemove={(i) =>
                      mutate([{ op: "tokens", tokens: doc.tokens.filter((_, j) => j !== i) }])
                    }
                    onApply={(t) =>
                      mutate(
                        selection
                          .filter(
                            (id) =>
                              !doc.nodes[id].locked &&
                              (t.type !== "typography" || doc.nodes[id].type === "TEXT"),
                          )
                          .map((id) => ({
                            op: "update",
                            id,
                            props: tokenApplyProps(t, tokenTarget),
                          })),
                      )
                    }
                  />
                ) : (
                  <ResourcePanel
                    doc={doc}
                    selected={selected}
                    onInsert={insert}
                    onVector={insertVector}
                    onSvg={() => setModal("svg")}
                    onImage={() => assetInput.current.click()}
                    onAsset={insertAsset}
                    onComponent={() => mutate([{ op: "component", id: selected.id }])}
                    onDuplicate={async (n) => {
                      const copied = duplicateOperations(doc, [n.id], page);
                      if (await mutate(copied.operations)) setSelection(copied.ids);
                    }}
                  />
                )}
                <footer className="panel-footer">
                  <Button
                    icon={ArrowLeft}
                    label={tr("返回项目管理台", "Back to projects")}
                    onClick={home}
                  >
                    {tr("返回管理台", "Back to projects")}
                  </Button>
                </footer>
              </aside>
            )}
            {left && <PanelResize side="left" width={leftWidth} onChange={setLeftWidth} />}
            <main
              className={`design-canvas tool-${tool} ${agentPicking ? "agent-picking" : ""}`}
              ref={canvas}
              tabIndex={0}
              aria-label={tr("设计画布", "Design canvas")}
              onContextMenu={(event) => {
                if (!delivery || delivery.projectId !== doc.id || agentPicking || annotation)
                  return;
                event.preventDefault();
                setDeliveryMenu({
                  left: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
                  top: Math.max(8, Math.min(event.clientY, window.innerHeight - 42)),
                });
              }}
              onPointerDownCapture={(e) => {
                if (!agentPicking || !(e.target as Element).closest(".scene-svg")) return;
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerMoveCapture={(e) => {
                if (agentPicking && (e.target as Element).closest(".scene-svg"))
                  setAgentHover(
                    (e.target as Element).closest<HTMLElement>("[data-node-id]")?.dataset.nodeId ||
                      page,
                  );
              }}
              onPointerLeave={() => agentPicking && setAgentHover(null)}
              onClickCapture={(e) => {
                if (!agentPicking || !(e.target as Element).closest(".scene-svg") || e.button !== 0)
                  return;
                e.preventDefault();
                e.stopPropagation();
                attach(
                  (e.target as Element).closest<HTMLElement>("[data-node-id]")?.dataset.nodeId ||
                    page,
                );
              }}
              onPointerDown={(e) => begin(e, null)}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={() => {
                const original = pointer.current?.doc;
                pointer.current = null;
                setGesture(null);
                if (original) accept(original);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files[0]) importDesign(e.dataTransfer.files[0]);
              }}
            >
              {deliveryMenu && delivery?.projectId === doc.id && (
                <div
                  className="delivery-context-menu"
                  role="menu"
                  aria-label={tr("交付设计稿操作", "Delivered design actions")}
                  style={deliveryMenu}
                  onPointerDown={(event) => event.stopPropagation()}
                  onBlur={() => setDeliveryMenu(null)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation();
                    setDeliveryMenu(null);
                    canvas.current?.focus();
                  }}
                >
                  <UiButton role="menuitem" autoFocus onClick={addDelivery}>
                    {tr("将设计稿添加到会话", "Add design to chat")}
                  </UiButton>
                </div>
              )}
              {agentPicking && (
                <div
                  className="agent-pick-banner"
                  role="status"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <MousePointer2 size={14} />
                  <span>
                    {tr(
                      "点击页面空白或节点，加入 Agent 对话",
                      "Click a blank area or a layer to add it to the agent chat.",
                    )}
                  </span>
                  <Button
                    icon={X}
                    label={tr("取消选择 · Esc", "Cancel selection · Esc")}
                    onClick={startAgentPicker}
                  />
                </div>
              )}
              {agentPicking && agentHover === page && (
                <div
                  className="agent-pick-page"
                  aria-label={tr("选择页面 {0}", "Select page {0}", currentPage.name)}
                />
              )}
              <svg width="100%" height="100%" className="scene-svg" ref={sceneSvg}>
                <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
                  {scene}
                  {gesture?.mode === "marquee" && (
                    <rect
                      className="marquee-selection"
                      aria-label={tr("框选区域", "Marquee selection")}
                      x={Math.min(gesture.p.x, gesture.end.x)}
                      y={Math.min(gesture.p.y, gesture.end.y)}
                      width={Math.abs(gesture.end.x - gesture.p.x)}
                      height={Math.abs(gesture.end.y - gesture.p.y)}
                      fill="var(--design-selection)"
                      fillOpacity="0.1"
                      stroke="var(--design-selection)"
                      strokeWidth={1 / zoom}
                      pointerEvents="none"
                    />
                  )}
                  {pen.length > 0 && (
                    <g className="pen-preview" pointerEvents="none">
                      <path
                        d={penPath(pen)}
                        fill="none"
                        stroke="var(--design-selection)"
                        strokeWidth={2 / zoom}
                      />
                      {pen.map((p, i) => (
                        <g key={i}>
                          {p.hx || p.hy ? (
                            <>
                              <line
                                x1={p.x - p.hx}
                                y1={p.y - p.hy}
                                x2={p.x + p.hx}
                                y2={p.y + p.hy}
                                stroke="var(--design-selection)"
                                strokeWidth={1 / zoom}
                              />
                              <circle
                                cx={p.x + p.hx}
                                cy={p.y + p.hy}
                                r={3 / zoom}
                                fill="var(--design-selection)"
                              />
                            </>
                          ) : null}
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r={4 / zoom}
                            fill={i === 0 ? "var(--design-selection)" : "white"}
                            stroke="var(--design-selection)"
                            strokeWidth={1 / zoom}
                          />
                        </g>
                      ))}
                    </g>
                  )}
                </g>
              </svg>
              {agentEdits?.projectId === doc.id &&
                agentEdits.page === page &&
                agentEdits.revision === doc.revision && (
                  <AgentConstruction
                    key={agentEdits.revision}
                    targets={agentEdits.targets}
                    pan={pan}
                    zoom={zoom}
                    scene={sceneSvg}
                  />
                )}
              {annotation && (
                <VisualAnnotation
                  source={annotation}
                  onClose={() => setAnnotation(null)}
                  onAttach={async (data) => {
                    await lumo.invoke("composer.write", {
                      mode: "append",
                      files: [{ name: tr("设计稿标注.png", "design-annotation.png"), data }],
                    });
                    setAnnotation(null);
                    setNotice(
                      tr("已将标注图加入会话草稿", "Annotated image added to the chat draft."),
                    );
                  }}
                />
              )}
              <div className="canvas-bottom" onPointerDown={(e) => e.stopPropagation()}>
                {pen.length > 0 && (
                  <div className="canvas-pen-actions" onPointerDown={(e) => e.stopPropagation()}>
                    <span>
                      {tr(
                        "{0} 个锚点",
                        pen.length === 1 ? "{0} anchor" : "{0} anchors",
                        pen.length,
                      )}
                    </span>
                    <UiButton disabled={pen.length < 2} onClick={() => finishPen()}>
                      {tr("完成路径 ↵", "Finish path ↵")}
                    </UiButton>
                    <UiButton disabled={pen.length < 3} onClick={() => finishPen(true)}>
                      {tr("闭合路径", "Close path")}
                    </UiButton>
                    <UiButton onClick={() => setPenPoints([])}>
                      {tr("取消 Esc", "Cancel · Esc")}
                    </UiButton>
                  </div>
                )}
                <span>
                  {agentPicking
                    ? agentHover && doc.nodes[agentHover]
                      ? tr(
                          "选择：{0} · 点击加入对话 · Esc 取消",
                          "Selected: {0} · Click to add to chat · Esc to cancel",
                          doc.nodes[agentHover].name,
                        )
                      : tr(
                          "悬停预览目标 · 点击加入对话 · Esc 取消",
                          "Hover to preview · Click to add to chat · Esc to cancel",
                        )
                    : tool === "select"
                      ? vectorEdit
                        ? tr(
                            "拖动锚点或曲线手柄 · Esc 结束编辑",
                            "Drag anchors or curve handles · Esc to finish",
                          )
                        : tr(
                            "拖动空白区域框选 · Shift 多选 · 拖动图层移动",
                            "Drag empty space to select · Shift to add · Drag layers to move",
                          )
                      : tool === "hand"
                        ? tr("拖动画布以平移", "Drag to pan")
                        : tool === "VECTOR"
                          ? tr(
                              "点击添加锚点 · 拖动绘制曲线 · 点击首点闭合 · Enter 完成",
                              "Click to add an anchor · Drag for a curve · Click the first anchor to close · Enter to finish",
                            )
                          : tr(
                              "点击画布添加{0}",
                              "Click the canvas to add: {0}",
                              nodeTypeLabel(tool),
                            )}
                </span>
                {selection.length > 0 && (
                  <span>{tr("{0} 个已选中", "{0} selected", selection.length)}</span>
                )}
              </div>
              <FloatingToolbar>
                {" "}
                <div
                  className="studio-toolbar"
                  role="toolbar"
                  aria-label={tr("画布工具", "Canvas tools")}
                  onPointerDown={(e) => e.stopPropagation()}
                  onWheel={(e) => e.stopPropagation()}
                >
                  <div className="tool-group">
                    {(
                      [
                        [MousePointer2, tr("选择 V", "Select V"), "select"],
                        [Hand, tr("平移 H", "Pan H"), "hand"],
                        [Frame, tr("画框 F", "Frame F"), "FRAME"],
                        [Square, tr("矩形 R", "Rectangle R"), "RECTANGLE"],
                        [Component, tr("椭圆 O", "Ellipse O"), "ELLIPSE"],
                        [Type, tr("文本 T", "Text T"), "TEXT"],
                        [Minus, tr("直线 L", "Line L"), "LINE"],
                        [PenTool, tr("矢量路径 P", "Vector path P"), "VECTOR"],
                      ] as const
                    ).map(([Icon, label, value]) => (
                      <Button
                        key={value}
                        icon={Icon}
                        label={label}
                        active={tool === value}
                        onClick={() => {
                          setAgentPicking(false);
                          setAgentHover(null);
                          setTool(value);
                        }}
                      />
                    ))}
                  </div>
                  <div className="tool-group">
                    <Button
                      icon={Undo2}
                      label={tr("撤销 ⌘Z", "Undo ⌘Z")}
                      disabled={busy}
                      onClick={() => mutate([], "undo")}
                    />
                    <Button
                      icon={Redo2}
                      label={tr("重做 ⇧⌘Z", "Redo ⇧⌘Z")}
                      disabled={busy}
                      onClick={() => mutate([], "redo")}
                    />
                    <span className="divider" />
                    <Button
                      icon={Minus}
                      label={tr("缩小画布", "Zoom out")}
                      onClick={() => setZoom((z) => Math.max(0.05, z / 1.2))}
                    />
                    <UiButton
                      className="zoom-label"
                      onClick={() => fit()}
                      title={tr("适应画布", "Fit canvas")}
                    >
                      {Math.round(zoom * 100)}%
                    </UiButton>
                    <Button
                      icon={Plus}
                      label={tr("放大画布", "Zoom in")}
                      onClick={() => setZoom((z) => Math.min(8, z * 1.2))}
                    />
                    <Button
                      icon={Maximize2}
                      label={tr("适应画布 ⇧1", "Fit canvas ⇧1")}
                      onClick={fit}
                    />
                  </div>
                </div>
              </FloatingToolbar>

              {!left && (
                <Button
                  className="design-pane-toggle design-pane-toggle-left"
                  onPointerDown={(event) => event.stopPropagation()}
                  icon={PanelLeftClose}
                  label={tr("显示或隐藏图层面板", "Toggle layers panel")}
                  onClick={() => setLeft(true)}
                />
              )}
              {!right && (
                <Button
                  className="design-pane-toggle design-pane-toggle-right"
                  onPointerDown={(event) => event.stopPropagation()}
                  icon={PanelRightClose}
                  label={tr("显示或隐藏属性面板", "Toggle properties panel")}
                  onClick={() => setRight(true)}
                />
              )}
            </main>
            {right && <PanelResize side="right" width={rightWidth} onChange={setRightWidth} />}
            {right && (
              <aside
                className="inspector"
                onFocusCapture={(e) => {
                  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) editing.current = true;
                }}
                onBlurCapture={() => {
                  editing.current = false;
                }}
              >
                <header>
                  <strong>{tr("设计", "Design")}</strong>
                  <Button
                    className="design-pane-toggle"
                    icon={PanelRightClose}
                    label={tr("显示或隐藏属性面板", "Toggle properties panel")}
                    onClick={() => setRight(false)}
                  />
                  <span>
                    {selection.length > 1
                      ? layerCountLabel(selection.length)
                      : nodeTypeLabel(selected?.type || "DOCUMENT")}
                  </span>
                </header>
                {selection.length > 1 ? (
                  <MultiSelection
                    key={selection.join(":")}
                    nodes={selection.map((id) => doc.nodes[id]).filter(Boolean)}
                    onUpdate={(props) =>
                      mutate(
                        selection
                          .filter((id) => doc.nodes[id] && !doc.nodes[id].locked)
                          .map((id) => ({ op: "update", id, props })),
                      )
                    }
                    onClear={() => setSelection([])}
                  />
                ) : selected ? (
                  <>
                    <div className="selected-heading">
                      <Property
                        label={tr("图层名称", "Layer name")}
                        value={selected.name}
                        type="text"
                        onChange={(v) => update(selected.id, { name: v })}
                      />
                      <div className="selection-actions">
                        <Button
                          icon={Copy}
                          label={tr("复制图层 ⌘D", "Duplicate layer ⌘D")}
                          onClick={duplicate}
                        />
                        <Button icon={Group} label={tr("分组 ⌘G", "Group ⌘G")} onClick={group} />
                        <Button
                          icon={Ungroup}
                          label={tr("取消分组 ⇧⌘G", "Ungroup ⇧⌘G")}
                          disabled={selected.type !== "GROUP"}
                          onClick={ungroup}
                        />
                        <Button
                          icon={Trash2}
                          label={tr("删除图层", "Delete layer")}
                          onClick={remove}
                        />
                      </div>
                    </div>
                    <section>
                      <h3>{tr("布局与位置", "Layout and position")}</h3>
                      <div className="align-tools">
                        {(
                          [
                            [AlignLeft, tr("左对齐", "Align left"), "x-start"],
                            [AlignCenter, tr("水平居中", "Center horizontally"), "x-center"],
                            [AlignRight, tr("右对齐", "Align right"), "x-end"],
                            [AlignStartVertical, tr("顶部对齐", "Align top"), "y-start"],
                            [AlignCenterVertical, tr("垂直居中", "Center vertically"), "y-center"],
                            [AlignEndVertical, tr("底部对齐", "Align bottom"), "y-end"],
                          ] as const
                        ).map(([Icon, label, axis]) => (
                          <Button
                            key={axis}
                            icon={Icon}
                            label={label}
                            disabled={selection.length < 2}
                            onClick={() => align(axis)}
                          />
                        ))}
                      </div>
                      <div className="property-grid">
                        {field("X", "x")}
                        {field("Y", "y")}
                        {field("W", "width")}
                        {field("H", "height")}
                        {field(tr("旋转", "Rotation"), "rotation")}
                        {field(tr("圆角", "Corner radius"), "radius")}
                      </div>
                      <label className="check-property">
                        <Input
                          type="checkbox"
                          checked={!!selected.clip}
                          onChange={(e) => update(selected.id, { clip: e.target.checked })}
                        />
                        {tr("裁剪超出内容", "Clip content")}
                      </label>
                      <label className="select-property">
                        {tr("父图层", "Parent layer")}
                        <Select
                          aria-label={tr("移动到父图层", "Move to parent layer")}
                          value={selected.parentId || page}
                          onChange={(e) => {
                            const from = absolutePosition(doc, selected.id),
                              to = absolutePosition(doc, e.target.value);
                            mutate([
                              {
                                op: "move",
                                id: selected.id,
                                parentId: e.target.value,
                              },
                              {
                                op: "update",
                                id: selected.id,
                                props: { x: from.x - to.x, y: from.y - to.y },
                              },
                            ]);
                          }}
                        >
                          {Object.values(doc.nodes as DesignDocument["nodes"])
                            .filter(
                              (n) =>
                                n.id !== selected.id &&
                                ["PAGE", "FRAME", "GROUP", "COMPONENT"].includes(n.type),
                            )
                            .map((n) => (
                              <option key={n.id} value={n.id}>
                                {n.name}
                              </option>
                            ))}
                        </Select>
                      </label>
                    </section>
                    <section className="auto-layout-section">
                      <h3>{tr("自动布局", "Auto layout")}</h3>
                      {["FRAME", "GROUP", "COMPONENT"].includes(selected.type) && (
                        <>
                          <div
                            className="flow-control"
                            role="group"
                            aria-label={tr("自动布局方向", "Auto layout direction")}
                          >
                            {(
                              [
                                ["none", tr("自由", "Freeform"), "↗"],
                                ["vertical", tr("垂直", "Vertical"), "↓"],
                                ["horizontal", tr("水平", "Horizontal"), "→"],
                              ] as const
                            ).map(([value, label, glyph]) => (
                              <UiButton
                                key={value}
                                title={label}
                                aria-label={tr("布局{0}", "{0} layout", label)}
                                aria-pressed={(selected.layout || "none") === value}
                                className={(selected.layout || "none") === value ? "is-active" : ""}
                                onClick={() => update(selected.id, { layout: value })}
                              >
                                {glyph}
                                <span>{label}</span>
                              </UiButton>
                            ))}
                            <UiButton
                              title={tr("自动换行", "Auto wrap")}
                              aria-label={tr("自动换行", "Auto wrap")}
                              aria-pressed={!!selected.layoutWrap}
                              className={selected.layoutWrap ? "is-active" : ""}
                              disabled={!selected.layout || selected.layout === "none"}
                              onClick={() =>
                                update(selected.id, {
                                  layoutWrap: !selected.layoutWrap,
                                })
                              }
                            >
                              ↵<span>{tr("换行", "Wrap")}</span>
                            </UiButton>
                          </div>
                        </>
                      )}
                      <div className="property-grid size-modes">
                        {(
                          [
                            ["widthSizing", tr("宽度模式", "Width mode")],
                            ["heightSizing", tr("高度模式", "Height mode")],
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className="select-property">
                            <span>{label}</span>
                            <Select
                              aria-label={label}
                              value={selected[key] || "fixed"}
                              onChange={(e) => update(selected.id, { [key]: e.target.value })}
                            >
                              <option value="fixed">{tr("固定 Fixed", "Fixed")}</option>
                              <option
                                value="fill"
                                disabled={
                                  !["horizontal", "vertical"].includes(
                                    doc.nodes[selected.parentId]?.layout,
                                  )
                                }
                              >
                                {tr("填充 Fill", "Fill")}
                              </option>
                              <option value="hug" disabled={!selected.children.length}>
                                {tr("包裹 Hug", "Hug")}
                              </option>
                            </Select>
                          </label>
                        ))}
                      </div>
                      {["horizontal", "vertical"].includes(selected.layout) && (
                        <>
                          <div className="layout-alignment">
                            <div
                              className="alignment-grid"
                              role="group"
                              aria-label={tr("九宫格对齐", "Alignment grid")}
                            >
                              {["start", "center", "end"].flatMap((y) =>
                                ["start", "center", "end"].map((x) => {
                                  const props =
                                    selected.layout === "horizontal"
                                      ? { justify: x, align: y }
                                      : { justify: y, align: x };
                                  const active =
                                    (selected.justify || "start") === props.justify &&
                                    (selected.align || "start") === props.align;
                                  return (
                                    <UiButton
                                      key={x + y}
                                      aria-label={tr("对齐 {0} {1}", "Align {0} {1}", x, y)}
                                      aria-pressed={active}
                                      className={active ? "is-active" : ""}
                                      onClick={() => update(selected.id, props)}
                                    >
                                      <i />
                                    </UiButton>
                                  );
                                }),
                              )}
                            </div>
                            <div className="layout-spacing">
                              {field(tr("间距", "Gap"), "gap")}
                              {selected.layoutWrap && field(tr("行间距", "Row gap"), "counterGap")}
                              <Select
                                aria-label={tr("主轴分布", "Main axis distribution")}
                                value={selected.justify || "start"}
                                onChange={(e) =>
                                  update(selected.id, {
                                    justify: e.target.value,
                                  })
                                }
                              >
                                <option value="start">{tr("起始", "Start")}</option>
                                <option value="center">{tr("居中", "Center")}</option>
                                <option value="end">{tr("末端", "End")}</option>
                                <option value="space-between">
                                  {tr("两端分布", "Space between")}
                                </option>
                              </Select>
                            </div>
                          </div>
                          <label className="select-property">
                            {tr("交叉轴", "Cross axis")}
                            <Select
                              aria-label={tr("交叉轴对齐", "Cross axis alignment")}
                              value={selected.align || "start"}
                              onChange={(e) => update(selected.id, { align: e.target.value })}
                            >
                              <option value="start">{tr("起始对齐", "Align start")}</option>
                              <option value="center">{tr("居中对齐", "Align center")}</option>
                              <option value="end">{tr("末端对齐", "Align end")}</option>
                              <option value="stretch">{tr("拉伸", "Stretch")}</option>
                            </Select>
                          </label>
                          <div className="property-grid padding-grid">
                            {field(tr("左", "Left"), "paddingLeft")}
                            {field(tr("上", "Top"), "paddingTop")}
                            {field(tr("右", "Right"), "paddingRight")}
                            {field(tr("下", "Bottom"), "paddingBottom")}
                          </div>
                        </>
                      )}
                      {["horizontal", "vertical"].includes(
                        doc.nodes[selected.parentId]?.layout,
                      ) && (
                        <label className="check-property">
                          <Input
                            type="checkbox"
                            checked={selected.layoutPositioning === "absolute"}
                            onChange={(e) =>
                              update(selected.id, {
                                layoutPositioning: e.target.checked ? "absolute" : "auto",
                              })
                            }
                          />
                          {tr("绝对定位（脱离布局）", "Absolute position (ignore layout)")}
                        </label>
                      )}
                      <details className="size-constraints">
                        <summary>{tr("尺寸约束", "Size constraints")}</summary>
                        <div className="property-grid">
                          {field(tr("最小宽", "Min width"), "minWidth")}
                          {field(tr("最小高", "Min height"), "minHeight")}
                          {field(tr("最大宽", "Max width"), "maxWidth")}
                          {field(tr("最大高", "Max height"), "maxHeight")}
                        </div>
                      </details>
                    </section>
                    <section>
                      <h3>{tr("外观", "Appearance")}</h3>
                      <div className="color-property">
                        <label>
                          {tr("填充", "Fill")}
                          <ColorInput
                            key={selected.id + "fill"}
                            label={tr("填充颜色", "Fill color")}
                            value={selected.fill}
                            onChange={(v) => update(selected.id, { fill: v })}
                          />
                        </label>
                        {field(tr("色值", "Color value"), "fill", "text")}
                      </div>
                      <div className="color-property">
                        <label>
                          {tr("描边", "Stroke")}
                          <ColorInput
                            key={selected.id + "stroke"}
                            label={tr("描边颜色", "Stroke color")}
                            value={selected.stroke}
                            onChange={(v) => update(selected.id, { stroke: v })}
                          />
                        </label>
                        {field(tr("粗细", "Weight"), "strokeWidth")}
                      </div>
                      {field(tr("不透明度 0–1", "Opacity 0–1"), "opacity")}
                    </section>
                    {selected.type === "TEXT" && (
                      <section>
                        <h3>{tr("文字", "Text")}</h3>
                        <Textarea
                          id="node-text"
                          aria-label={tr("文本内容", "Text content")}
                          value={selected.text || ""}
                          onChange={(e) => {
                            const value = e.target.value;
                            setDoc((d) => ({
                              ...d,
                              nodes: {
                                ...d.nodes,
                                [selected.id]: {
                                  ...d.nodes[selected.id],
                                  text: value,
                                },
                              },
                            }));
                            setDirty(true);
                          }}
                          onBlur={(e) => update(selected.id, { text: e.target.value })}
                        />
                        {field(tr("字体", "Font family"), "fontFamily", "text")}
                        <div className="property-grid">
                          {field(tr("字号", "Font size"), "fontSize")}
                          {field(tr("字重", "Font weight"), "fontWeight")}
                          {field(tr("行高倍数", "Line height multiplier"), "lineHeight")}
                        </div>
                        <Select
                          aria-label={tr("文本对齐", "Text alignment")}
                          value={selected.textAlign || "left"}
                          onChange={(e) => update(selected.id, { textAlign: e.target.value })}
                        >
                          <option value="left">{tr("左对齐", "Align left")}</option>
                          <option value="center">{tr("居中", "Center")}</option>
                          <option value="right">{tr("右对齐", "Align right")}</option>
                        </Select>
                      </section>
                    )}
                    {selected.type === "VECTOR" && (
                      <section>
                        <h3>{tr("矢量路径", "Vector path")}</h3>
                        <UiButton
                          className="library-add"
                          onClick={() =>
                            setVectorEdit(vectorEdit === selected.id ? null : selected.id)
                          }
                        >
                          {vectorEdit === selected.id
                            ? tr("完成锚点编辑", "Finish editing anchors")
                            : tr("编辑锚点与曲线", "Edit anchors and curves")}
                        </UiButton>
                        <Property
                          label={tr("SVG 路径数据", "SVG path data")}
                          type="text"
                          value={selected.path || ""}
                          onChange={(v) => update(selected.id, { path: v })}
                        />
                      </section>
                    )}
                    <section>
                      <h3>{tr("图层顺序", "Layer order")}</h3>
                      <div className="inspector-buttons">
                        <UiButton
                          onClick={() =>
                            mutate([
                              {
                                op: "move",
                                id: selected.id,
                                parentId: selected.parentId,
                                index: 0,
                              },
                            ])
                          }
                        >
                          {tr("移到底层", "Send to back")}
                        </UiButton>
                        <UiButton
                          onClick={() =>
                            mutate([
                              {
                                op: "move",
                                id: selected.id,
                                parentId: selected.parentId,
                              },
                            ])
                          }
                        >
                          {tr("移到顶层", "Bring to front")}
                        </UiButton>
                      </div>
                    </section>
                  </>
                ) : (
                  <div className="document-inspector">
                    <div className="inspector-symbol">
                      <MousePointer2 size={26} />
                    </div>
                    <h3>{tr("选择一个图层", "Select a layer")}</h3>
                    <p>
                      {tr("查看位置、样式和布局。", "View position, style, and layout.")}
                      <br />
                      {tr(
                        "使用“交给 Agent”选择页面或图层，或圈画后提问。",
                        "Share a page or layer with the agent, or annotate the design and ask a question.",
                      )}
                    </p>
                    <section>
                      <h3>{tr("项目", "Project")}</h3>
                      <Property
                        label={tr("名称", "Name")}
                        value={doc.name}
                        type="text"
                        onChange={(v) => mutate([{ op: "rename", name: v }]).then(loadList)}
                      />
                      <p>
                        {tr(
                          "{0} 个节点",
                          Object.keys(doc.nodes).length === 1 ? "{0} node" : "{0} nodes",
                          Object.keys(doc.nodes).length,
                        )}{" "}
                        · {pageCountLabel(doc.pageIds.length)}
                      </p>
                    </section>
                  </div>
                )}
                {!!selection.length && (
                  <section className="selection-export">
                    <h3>{tr("导出所选区域", "Export selection")}</h3>
                    <p>{layerCountLabel(selection.length)}</p>
                    <div>
                      <Select
                        aria-label={tr("所选区域导出格式", "Selection export format")}
                        value={exportFormat}
                        onChange={(event) => setExportFormat(event.target.value)}
                      >
                        <option value="png">{tr("PNG 图片", "PNG image")}</option>
                        <option value="svg">{tr("SVG 矢量图", "SVG vector")}</option>
                      </Select>
                      <UiButton
                        className="primary"
                        disabled={busy}
                        onClick={() => exportDesign(exportFormat, "selection")}
                      >
                        <Download size={14} />
                        {tr("导出", "Export")}
                      </UiButton>
                    </div>
                  </section>
                )}
                {!!doc.warnings?.length && (
                  <details className="import-report">
                    <summary>
                      <AlertCircle size={13} />
                      {tr("导入兼容报告", "Import compatibility report")}
                    </summary>
                    {doc.warnings.map((w, i) => (
                      <p key={i}>{w}</p>
                    ))}
                  </details>
                )}
              </aside>
            )}
          </div>
        </>
      )}
      {modal === "delete" && deleting && (
        <Modal title={tr("移除设计稿", "Remove design")} onClose={() => setModal("")}>
          <p>
            {tr(
              "删除“{0}”及其本机撤销记录？请先导出需要保留的设计。此操作无法撤销。",
              "Delete “{0}” and its local undo history? Export any design you want to keep first. This cannot be undone.",
              deleting.name,
            )}
          </p>
          <div className="dialog-actions">
            <UiButton
              aria-label={tr("返回项目管理台", "Back to projects")}
              onClick={home}
              disabled={busy || dirty}
            >
              {tr("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary"
              disabled={busy}
              onClick={() =>
                safe(async () => {
                  setBusy(true);
                  try {
                    const fresh = await api("get", { projectId: deleting.id });
                    await api("delete", {
                      projectId: fresh.id,
                      expectedRevision: fresh.revision,
                      commandId: newId(),
                    });
                    if (doc?.id === fresh.id) {
                      docRef.current = null;
                      setDoc(null);
                      setSelection([]);
                    }
                    await loadList();
                    setModal("");
                  } finally {
                    setBusy(false);
                  }
                })
              }
            >
              {tr("确认删除", "Delete design")}
            </UiButton>
          </div>
          {error && <MessageFeedback>{error}</MessageFeedback>}
        </Modal>
      )}
      {modal === "new" && !doc && (
        <NewProject busy={busy} onClose={() => setModal("")} onCreate={create} />
      )}
      {modal === "import" && (
        <Modal title={tr("导入到 Design", "Import to Design")} onClose={() => setModal("")}>
          <UiButton
            className="import-dropzone"
            disabled={busy}
            onClick={() => fileInput.current.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              importDesign(e.dataTransfer.files[0]);
            }}
          >
            <Upload size={28} />
            <strong>{tr("选择文件，或拖到这里", "Choose a file or drop it here")}</strong>
            <span>
              {tr(
                ".fig · .sketch · .design · SVG · 图片",
                ".fig · .sketch · .design · SVG · Images",
              )}
            </span>
          </UiButton>
          <p className="dialog-hint">
            {doc
              ? tr(
                  "导入内容会添加到当前页面，一次最多 200 个图层。需要独立项目时，请返回管理台导入。",
                  "Import up to 200 layers into the current page. To import as a separate project, go back to Projects first.",
                )
              : tr(
                  "导入为可独立编辑的本机项目。复杂效果与源软件的差异会记录在导入报告中。",
                  "Import as an editable local project. The import report lists differences in complex effects.",
                )}
          </p>
          <div className="or-divider">{tr("或从在线设计稿开始", "Or import an online design")}</div>
          <UiButton className="wide-button" onClick={() => setModal("figma")}>
            <Link2 size={17} />
            {tr("导入 Figma 链接", "Import Figma link")}
            <ChevronRight size={16} />
          </UiButton>
          {error && <MessageFeedback>{error}</MessageFeedback>}
        </Modal>
      )}
      {modal === "figma" && (
        <FigmaImport
          onClose={() => setModal("")}
          onImport={doc ? placeImported : create}
          report={setError}
        />
      )}
      {modal === "export" && (
        <Modal title={tr("导出设计稿", "Export design")} onClose={() => setModal("")}>
          <p className="dialog-hint">
            {tr(
              "选择可编辑文件继续设计，或按所选范围导出图片。",
              "Export an editable file to continue designing, or export an image of the selected area.",
            )}
          </p>
          <label className="select-property export-scope">
            {tr("图片导出范围", "Image export area")}
            <Select
              aria-label={tr("图片导出范围", "Image export area")}
              value={exportScope}
              onChange={(event) => setExportScope(event.target.value)}
            >
              <option value="page">{tr("当前页面", "Current page")}</option>
              <option value="selection" disabled={!selection.length}>
                {tr("所选区域", "Selection")}
                {selection.length
                  ? ` · ${layerCountLabel(selection.length)}`
                  : tr("（请先选择图层）", " (select layers first)")}
              </option>
            </Select>
          </label>
          <p className="dialog-hint">
            {tr(
              "PNG 自动适配安全分辨率，超大页面会等比缩小；SVG 保留原始矢量尺寸。",
              "PNG exports scale large pages down proportionally. SVG exports keep the original vector dimensions.",
            )}
          </p>
          <div className="export-options">
            {(
              [
                [
                  "fig",
                  tr("Figma 文件", "Figma file"),
                  tr(".fig · 可编辑图层", ".fig · Editable layers"),
                ],
                [
                  "sketch",
                  tr("Sketch 文件", "Sketch file"),
                  tr(".sketch · 基础图层与文本", ".sketch · Basic layers and text"),
                ],
                [
                  "design",
                  tr("Design 项目", "Design project"),
                  tr(".design · 完整本机项目", ".design · Complete local project"),
                ],
                [
                  "svg",
                  tr("SVG 矢量图", "SVG vector"),
                  tr(
                    "{0} · 可导入多数设计软件",
                    "{0} · Works with most design apps",
                    exportScope === "selection"
                      ? tr("所选区域", "Selection")
                      : tr("当前页面", "Current page"),
                  ),
                ],
                [
                  "png",
                  tr("PNG 图片", "PNG image"),
                  tr(
                    "{0} · 视觉交付",
                    "{0} · Image for delivery",
                    exportScope === "selection"
                      ? tr("所选区域", "Selection")
                      : tr("当前页面", "Current page"),
                  ),
                ],
                [
                  "tokens.json",
                  tr("设计系统", "Design system"),
                  tr("DTCG JSON · 设计令牌", "DTCG JSON · Design tokens"),
                ],
              ] as const
            ).map(([id, name, hint]) => (
              <UiButton key={id} disabled={busy} onClick={() => exportDesign(id)}>
                <Download size={17} />
                <span>
                  {name}
                  <small>{hint}</small>
                </span>
                {busy && <LoaderCircle className="spin" size={14} />}
              </UiButton>
            ))}
          </div>
          <p className="dialog-hint">
            {tr(
              "跨软件的复杂组件、字体和效果请在目标软件中复核。Design 项目保留本机文档数据。",
              "Check complex components, fonts, and effects in the destination app. A Design project retains the complete local document.",
            )}
          </p>
          {error && <MessageFeedback>{error}</MessageFeedback>}
        </Modal>
      )}
      {modal === "token" && tokenDraft && (
        <Modal
          title={
            tokenDraft.index === null
              ? tr("新增设计样式", "New design style")
              : tr("编辑设计样式", "Edit design style")
          }
          onClose={() => setModal("")}
        >
          <TokenEditor
            initial={tokenDraft.token}
            tokens={doc.tokens}
            busy={busy}
            onCancel={() => setModal("")}
            onSave={async (token) => {
              const tokens: any[] = [...doc.tokens];
              if (tokenDraft.index === null) tokens.push(token);
              else tokens[tokenDraft.index] = token;
              if (await mutate([{ op: "tokens", tokens }])) setModal("");
            }}
          />
        </Modal>
      )}
      {modal === "svg" && (
        <Modal title={tr("添加 SVG 图形", "Add SVG")} onClose={() => setModal("")}>
          <p className="dialog-hint">
            {tr(
              "粘贴 SVG 即可重建为可编辑图层。也可以直接在画布按 ⌘V 粘贴 SVG，或使用钢笔工具绘制。",
              "Paste SVG code to create editable layers. You can also paste SVG directly onto the canvas with ⌘V or draw with the Pen tool.",
            )}
          </p>
          <Textarea
            aria-label={tr("SVG 源码", "SVG code")}
            value={svgSource}
            placeholder='<svg viewBox="0 0 100 100">…</svg>'
            onChange={(e) => setSvgSource(e.target.value)}
          />
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="dialog-actions">
            <UiButton onClick={() => setModal("")}>{tr("取消", "Cancel")}</UiButton>
            <UiButton
              className="primary"
              disabled={busy || !svgSource.trim()}
              onClick={() =>
                safe(async () => {
                  if (await placeImported(importSvg(svgSource, tr("SVG 图形", "SVG graphic")))) {
                    setSvgSource("");
                    setModal("");
                  }
                })
              }
            >
              {tr("添加到画布", "Add to canvas")}
            </UiButton>
          </div>
        </Modal>
      )}
    </div>
  );
}
const thumbnailCache = new Map<any, any>();
function ProjectPreview({ project }: any) {
  const cacheKey = project.id + ":" + project.revision;
  const [image, setImage] = useState(() => thumbnailCache.get(cacheKey));
  const root = useRef<any>(null);
  useEffect(() => {
    let active = true,
      started = false;
    setImage(thumbnailCache.get(cacheKey));
    if (thumbnailCache.has(cacheKey)) return;
    const load = async () => {
      if (started) return;
      started = true;
      try {
        const document = await api("get", { projectId: project.id });
        const svg = exportSvg(document, document.pageIds[0]);
        const source = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        if (thumbnailCache.size >= 24) thumbnailCache.delete(thumbnailCache.keys().next().value);
        thumbnailCache.set(cacheKey, source);
        if (active) setImage(source);
      } catch {
        /* The project remains openable when a thumbnail is unavailable. */
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void load();
        }
      },
      { rootMargin: "100px" },
    );
    observer.observe(root.current);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [cacheKey, project.id]);
  return (
    <span ref={root} className="design-project-thumbnail">
      {image ? (
        <img src={image} alt={project.name + tr(" 预览", " preview")} />
      ) : (
        <Frame size={30} aria-hidden="true" />
      )}
    </span>
  );
}
function MultiSelection({ nodes, onUpdate, onClear }: any) {
  const editable = nodes.filter((node) => !node.locked);
  const common = (key) =>
    nodes.every((node) => node[key] === nodes[0]?.[key]) ? nodes[0]?.[key] : undefined;
  return (
    <section className="design-multi-selection">
      <h2>
        {tr(
          "已选择 {0} 个图层",
          nodes.length === 1 ? "{0} layer selected" : "{0} layers selected",
          nodes.length,
        )}
      </h2>
      <p>
        {tr(
          "以下修改应用到 {0} 个可编辑图层。",
          editable.length === 1
            ? "Changes apply to {0} editable layer."
            : "Changes apply to {0} editable layers.",
          editable.length,
        )}
        {nodes.length !== editable.length &&
          tr("锁定图层会保留原样。", "Locked layers stay as they are.")}
      </p>
      <button type="button" className="design-clear-selection" onClick={onClear}>
        {tr("取消选择", "Clear selection")}
      </button>
      <h3>{tr("共同属性", "Shared properties")}</h3>
      {(
        [
          [tr("宽度", "Width"), "width"],
          [tr("高度", "Height"), "height"],
          [tr("不透明度 0–1", "Opacity 0–1"), "opacity"],
        ] as const
      ).map(([label, key]) => (
        <Property
          key={key}
          label={label}
          type="number"
          value={common(key) ?? ""}
          mixed={common(key) === undefined}
          onChange={(value) => onUpdate({ [key]: value })}
        />
      ))}
      <div className="design-multi-fill">
        <span>{tr("填充颜色", "Fill color")}</span>
        {common("fill") === undefined && <small>{tr("混合值", "Mixed")}</small>}
        <ColorInput
          label={tr("批量填充颜色", "Fill color for selected layers")}
          value={common("fill") || "none"}
          onChange={(fill) => onUpdate({ fill })}
        />
      </div>
      <h3>{tr("所选图层", "Selected layers")}</h3>
      <ul>
        {nodes.map((node) => (
          <li key={node.id}>
            <span>{node.name}</span>
            <small>{node.locked ? tr("已锁定", "Locked") : nodeTypeLabel(node.type)}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
function Property({ label, value, type, onChange, mixed = false }: any) {
  const [draft, setDraft] = useState(
    typeof value === "number" ? String(Math.round(value * 10000) / 10000) : String(value),
  );
  useEffect(
    () =>
      setDraft(
        typeof value === "number" ? String(Math.round(value * 10000) / 10000) : String(value),
      ),
    [value],
  );
  const [invalid, setInvalid] = useState(false);
  const cancelling = useRef(false);
  const commit = () => {
    if (cancelling.current) {
      cancelling.current = false;
      setInvalid(false);
      return;
    }
    if (
      draft ===
      (typeof value === "number" ? String(Math.round(value * 10000) / 10000) : String(value))
    )
      return;
    const v = type === "number" ? Number(draft) : draft;
    if (type === "number" && (!draft.trim() || !Number.isFinite(v))) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onChange(v);
  };
  return (
    <label className="property">
      <span>{label}</span>
      <Input
        type={type}
        step={type === "number" ? "any" : undefined}
        aria-label={label}
        aria-invalid={invalid || undefined}
        placeholder={mixed ? tr("混合值", "Mixed") : undefined}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelling.current = true;
            setInvalid(false);
            setDraft(
              typeof value === "number" ? String(Math.round(value * 10000) / 10000) : String(value),
            );
            e.currentTarget.blur();
          }
        }}
      />
      {invalid && (
        <MessageFeedback>{tr("请输入有效数字", "Enter a valid number.")}</MessageFeedback>
      )}
    </label>
  );
}
function NewProject({ onCreate, onClose, busy }: any) {
  const [draftName, setName] = useState<string>(),
    [template, setTemplate] = useState("empty");
  const name = draftName ?? tr("未命名设计", "Untitled design");
  return (
    <Modal title={tr("新建设计项目", "New design project")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onCreate(template === "starter" ? starterDocument(name) : emptyDocument(name));
        }}
      >
        <label className="form-label">
          {tr("项目名称", "Project name")}
          <Input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={tr("项目名称", "Project name")}
          />
        </label>
        <div className="template-options">
          <UiButton
            type="button"
            className={template === "empty" ? "chosen" : ""}
            onClick={() => setTemplate("empty")}
          >
            <Plus size={24} />
            <strong>{tr("空白画布", "Blank canvas")}</strong>
            <span>{tr("从零开始，自由创作", "Start from scratch")}</span>
          </UiButton>
          <UiButton
            type="button"
            className={template === "starter" ? "chosen" : ""}
            onClick={() => setTemplate("starter")}
          >
            <Frame size={24} />
            <strong>{tr("起步模板", "Starter template")}</strong>
            <span>{tr("桌面页面与基础设计系统", "Desktop page and basic design system")}</span>
          </UiButton>
        </div>
        <div className="dialog-actions">
          <UiButton type="button" onClick={onClose}>
            {tr("取消", "Cancel")}
          </UiButton>
          <UiButton className="primary" disabled={busy} type="submit">
            {busy ? tr("正在创建…", "Creating…") : tr("创建项目", "Create project")}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
function fromFigmaJSON(file) {
  const d = emptyDocument(file.name || tr("Figma 设计", "Figma design"));
  d.pageIds = [];
  d.nodes = {};
  const color = (c) => {
    if (!c) return "none";
    return (
      "#" +
      [c.r, c.g, c.b]
        .map((v) =>
          Math.round(v * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  };
  const visit = (s, parent = null, origin: any = { x: 0, y: 0 }) => {
    const type =
      s.type === "CANVAS"
        ? "PAGE"
        : [
              "FRAME",
              "GROUP",
              "RECTANGLE",
              "ELLIPSE",
              "TEXT",
              "LINE",
              "VECTOR",
              "COMPONENT",
              "INSTANCE",
            ].includes(s.type)
          ? s.type
          : "GROUP";
    const b = s.absoluteBoundingBox || {},
      p = s.fills?.find((f) => f.visible !== false && f.type === "SOLID"),
      n = baseNode(type, parent, {
        id: s.id,
        name: s.name,
        x: (b.x || 0) - origin.x,
        y: (b.y || 0) - origin.y,
        width: b.width || 160,
        height: b.height || 100,
        fill: color(p?.color),
        opacity: s.opacity ?? 1,
        radius: s.cornerRadius || 0,
        text: s.characters || "",
        fontFamily: s.style?.fontFamily || "Inter",
        fontSize: s.style?.fontSize || 16,
        fontWeight: s.style?.fontWeight || 400,
        clip: !!s.clipsContent,
        layout:
          s.layoutMode === "HORIZONTAL"
            ? "horizontal"
            : s.layoutMode === "VERTICAL"
              ? "vertical"
              : "none",
        padding: s.paddingTop || 0,
        gap: s.itemSpacing || 0,
      });
    d.nodes[n.id] = n;
    for (const child of s.children || []) {
      const c = visit(child, n.id, { x: b.x || 0, y: b.y || 0 });
      n.children.push(c.id);
    }
    return n;
  };
  for (const p of file.document.children || []) {
    const n = visit(p);
    d.pageIds.push(n.id);
  }
  d.warnings = [
    tr(
      "Figma 链接已创建本机副本，后续编辑不会写回在线文件。复杂图形和图片建议使用 .fig 文件导入以保留更多数据。",
      "The Figma link created a local copy. Edits stay in this copy. Import a .fig file to preserve more data from complex graphics and images.",
    ),
  ];
  return d;
}
function FigmaImport({ onClose, onImport, report }: any) {
  const [url, setUrl] = useState(""),
    [token, setToken] = useState(""),
    [connected, setConnected] = useState(false),
    [saved, setSaved] = useState<any>([]),
    [working, setWorking] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    lumo
      .invoke("storage.get", { key: "designs" })
      .then((value) => setSaved(value?.items || []))
      .catch(() => {});
    figma("status")
      .then((s) => setConnected(s.connected))
      .catch((e) => setError(e.message));
  }, []);
  return (
    <Modal title={tr("导入 Figma 链接", "Import Figma link")} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setWorking(true);
          setError("");
          try {
            if (token.trim()) {
              await figma("connect", { token });
              setToken("");
              setConnected(true);
            }
            const source = parseDesignLink(url),
              file = await figma("file", { fileKey: source.fileKey });
            const pages: any[] = [];
            for (const page of file.document.children || []) {
              const result = await figma("nodes", {
                fileKey: source.fileKey,
                ids: [page.id],
                version: file.version,
              });
              if (result.nodes?.[page.id]?.document) pages.push(result.nodes[page.id].document);
            }
            await onImport(
              fromFigmaJSON({
                ...file,
                document: { ...file.document, children: pages },
              }),
            );
          } catch (e) {
            setError(e.message);
          } finally {
            setWorking(false);
          }
        }}
      >
        {!!saved.length && (
          <label className="form-label">
            {tr("已有 Figma 设计", "Existing Figma designs")}
            <Select
              aria-label={tr("已保存 Figma 设计", "Saved Figma designs")}
              value=""
              onChange={(e) => setUrl(e.target.value)}
            >
              <option value="">
                {tr("选择旧版插件中的设计链接…", "Choose a design link from the previous plugin…")}
              </option>
              {saved.map((item, i) => (
                <option key={i} value={item.url || "https://www.figma.com/design/" + item.fileKey}>
                  {item.name || item.fileKey}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="form-label">
          {tr("Figma 设计链接", "Figma design link")}
          <Input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.figma.com/design/…"
          />
        </label>
        <label className="form-label">
          {connected
            ? tr("更新访问令牌（可选）", "Update access token (optional)")
            : tr("Figma 个人访问令牌", "Figma personal access token")}
          <Input
            type="password"
            required={!connected}
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
            placeholder={
              connected
                ? tr("已使用本机保存的凭据", "Using saved credentials")
                : tr("需要账号与文件读取权限", "Requires account and file-read permissions")
            }
          />
        </label>
        <p className="dialog-hint">
          {tr(
            "令牌使用现有本机凭据存储。导入后无需保持在线，编辑不会改动源文件。",
            "The access token uses local credential storage. After import, you can edit the local copy offline.",
          )}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="dialog-actions">
          {connected && (
            <UiButton
              type="button"
              onClick={async () => {
                try {
                  await figma("disconnect");
                  setConnected(false);
                } catch (e) {
                  setError(e.message);
                }
              }}
            >
              {tr("断开 Figma", "Disconnect Figma")}
            </UiButton>
          )}
          <UiButton type="button" onClick={onClose}>
            {tr("取消", "Cancel")}
          </UiButton>
          <UiButton type="submit" className="primary" disabled={working}>
            {working
              ? tr("正在读取设计…", "Reading design…")
              : tr("导入为本机项目", "Import as local project")}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
if (lumo.isRuntime) {
  lumo.tools.handle("preview", async ({ nodeId }, context) => {
    const doc = await api("get", { projectId: context.scope.projectId });
    return previewDesign(
      doc,
      nodeId || (doc.nodes[context.scope.nodeId] ? context.scope.nodeId : doc.pageIds[0]),
    );
  });
  lumo.tools.handle("export", async ({ format = "design" }, context) => {
    const doc = await api("get", { projectId: context.scope.projectId });
    const data =
      format === "fig"
        ? await exportFig(doc)
        : format === "sketch"
          ? exportSketch(doc)
          : format === "svg"
            ? encoder.encode(exportSvg(doc, doc.pageIds[0]))
            : format === "tokens"
              ? encoder.encode(JSON.stringify(exportTokens(doc.tokens), null, 2))
              : encoder.encode(JSON.stringify(doc));
    if (data.length > 5 * 1024 * 1024)
      throw Error(
        tr(
          "Agent 工具导出上限 5 MB，请在 Design 界面导出较大项目",
          "Agent exports are limited to 5 MB. Export larger projects from the Design interface.",
        ),
      );
    return {
      projectId: doc.id,
      revision: doc.revision,
      name: doc.name + "." + ({ tokens: "tokens.json" }[format] || format),
      encoding: "base64",
      data: bytesBase64(data),
    };
  });
} else createRoot(document.getElementById("root")).render(<Studio />);
