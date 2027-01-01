import { t as translate, useLocale } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { createPortal } from "react-dom";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FolderClosed,
  Loader2,
  Pin,
  PinOff,
  Plus,
  ShieldAlert,
  UserRound,
  Users,
} from "lucide-react";
import type { Workspace } from "../lib/types";
import type { NavigationSession } from "../lib/navigation-sessions";
import { SessionContext } from "./SessionActions";
import { Avatar } from "./Avatar";
import { useHub } from "../lib/store";
import { useComposerRoleId } from "../lib/composer-draft";
import { roleForConversation } from "../lib/role-records";
import { ProjectContext } from "./ProjectContext";
import { projectGroups } from "@lumo/protocol/project-groups";
import { computerReference } from "../lib/computer-identity";
import {
  manageComputerSession,
  markComputerSessionViewed,
  newComputerSession,
} from "../lib/computer-workspace";
import { ComputerSessionContext } from "./ComputerSessionContext";
import { errorText } from "../lib/bridge";
import { canReferenceSession, SESSION_DROP_EVENT } from "../lib/session-mentions";
import {
  manualOrder,
  orderProjectSessions,
  retainRunningSessionOrders,
  type SidebarOrders,
} from "../lib/sidebar-order";

const activity = (s: NavigationSession) => s.activity;
const sessionBusy = (s: NavigationSession) => s.busy;

const orderKey = "lumo.sidebar-order.v1";
const completionKey = "lumo.sidebar-completions.v1";
const recentLimit = 10;

type CompletionViews = { since: number; viewed: Record<string, number> };

function readCompletionViews(): CompletionViews {
  try {
    const saved = JSON.parse(localStorage.getItem(completionKey) || "null");
    if (typeof saved?.since === "number" && saved.viewed && typeof saved.viewed === "object")
      return saved;
  } catch {
    /* storage unavailable */
  }
  return { since: Date.now(), viewed: {} };
}

function readOrders(): SidebarOrders {
  try {
    const value = JSON.parse(localStorage.getItem(orderKey) || "{}");
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, ids]) => Array.isArray(ids) && ids.every((id) => typeof id === "string"),
      ),
    ) as SidebarOrders;
  } catch {
    return {};
  }
}

type SortTarget = { id: string; scope: string; after: boolean };
type SortGesture = {
  source: HTMLElement;
  scope: string;
  id: string;
  pointer: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  sessionId?: string;
  started: boolean;
};

const SortContext = createContext<{
  source: HTMLElement | null;
  target: SortTarget | null;
  moveAdjacent: (scope: string, id: string, down: boolean) => void;
}>({ source: null, target: null, moveAdjacent: () => {} });

function SortableRow({
  id,
  scope,
  label,
  children,
}: {
  id: string;
  scope: string;
  label: string;
  children: ReactNode;
}) {
  const { source, target, moveAdjacent } = useContext(SortContext);
  const reorderable = scope !== "recentChats";
  const row = useRef<HTMLDivElement>(null);
  const edge =
    target?.id === id && target.scope === scope
      ? target.after
        ? " sidebar-drop-after"
        : " sidebar-drop-before"
      : "";
  return (
    <div
      ref={row}
      className={`sidebar-sort-row${edge}${source && source === row.current ? " sidebar-sort-source" : ""}`}
      data-sort-id={id}
      data-sort-scope={scope}
      data-sort-label={label}
      aria-keyshortcuts={reorderable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      onKeyDown={(event) => {
        if (!reorderable || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        if ((event.target as Element).closest("input,textarea,[contenteditable=true]")) return;
        event.preventDefault();
        moveAdjacent(scope, id, event.key === "ArrowDown");
      }}
    >
      {children}
    </div>
  );
}

function dropTarget(list: HTMLElement, gesture: SortGesture): SortTarget | null {
  if (gesture.scope === "recentChats") return null;
  const bounds = list.getBoundingClientRect();
  if (
    gesture.x < bounds.left ||
    gesture.x > bounds.right ||
    gesture.y < bounds.top ||
    gesture.y > bounds.bottom
  )
    return null;
  // A sticky project heading can cover session rows that still intersect the pointer.
  const projectHeading = document
    .elementFromPoint(gesture.x, gesture.y)
    ?.closest<HTMLElement>(".project-group > .sidebar-sort-row");
  if (projectHeading && projectHeading.dataset.sortScope !== gesture.scope) return null;
  const rows = list.querySelectorAll<HTMLElement>("[data-sort-scope]");
  let closest: SortTarget | null = null;
  let distance = Infinity;
  for (const row of rows) {
    const { sortId: id, sortScope: scope } = row.dataset;
    if (!id || scope !== gesture.scope) continue;
    const rect = row.getBoundingClientRect();
    const extent = row.parentElement?.classList.contains("project-group")
      ? row.parentElement.getBoundingClientRect()
      : rect;
    if (gesture.y >= extent.top && gesture.y <= extent.bottom)
      return id === gesture.id
        ? null
        : { id, scope, after: gesture.y > rect.top + rect.height / 2 };
    const gap = Math.min(Math.abs(gesture.y - extent.top), Math.abs(gesture.y - extent.bottom));
    if (gap < distance) {
      closest = id === gesture.id ? null : { id, scope, after: gesture.y > extent.bottom };
      distance = gap;
    }
  }
  return distance <= 24 ? closest : null;
}

function sessionDropTarget(gesture: SortGesture) {
  if (!gesture.sessionId) return;
  const composer = document
    .elementFromPoint(gesture.x, gesture.y)
    ?.closest<HTMLElement>("[data-session-drop-target]");
  if (composer?.dataset.sessionDropTarget !== gesture.sessionId) return composer;
}

export const SessionList = memo(function SessionList({
  sessions,
  workspaces,
  activeId,
  onSelect,
  onAddProject,
}: {
  sessions: NavigationSession[];
  workspaces: Workspace[];
  activeId: string;
  onSelect: (id: string) => void;
  onAddProject: () => void;
}) {
  useLocale();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [showAll, setShowAll] = useState<string[]>([]);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(true);
  const projectsId = useId();
  const [orders, setOrders] = useState(readOrders);
  const [completionViews, setCompletionViews] = useState(readCompletionViews);
  const viewResult = useCallback((session: NavigationSession, active: boolean) => {
    const reference = computerReference(session.id);
    if (!reference) useHub.getState().markSessionViewed(session.id, session.result?.id);
    else if (active)
      markComputerSessionViewed(reference.deviceId, reference.id, session.result?.id);
    if (session.completedAt && !session.result) {
      const at = session.completedAt;
      setCompletionViews((current) => ({
        ...current,
        viewed: { ...current.viewed, [session.id]: at },
      }));
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(completionKey, JSON.stringify(completionViews));
    } catch {
      /* storage unavailable */
    }
  }, [completionViews]);
  const previousRunningProjects = useRef(new Set<string>());
  const listRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<SortGesture | null>(null);
  const dragFrame = useRef(0);
  const ghost = useRef<HTMLDivElement>(null);
  const composerHover = useRef<HTMLElement>(null);
  const suppressClick = useRef(false);
  const [source, setSource] = useState<HTMLElement | null>(null);
  const [target, setTarget] = useState<SortTarget | null>(null);
  useEffect(
    () => () => {
      cancelAnimationFrame(dragFrame.current);
      composerHover.current?.removeAttribute("data-session-drag-over");
    },
    [],
  );
  const saveOrder = (scope: string, order: string[]) => {
    const next = { ...orders, [scope]: order };
    setOrders(next);
    try {
      localStorage.setItem(orderKey, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  const { visible, projects, recent, projectSessions } = useMemo(() => {
    const visible = sessions.filter((t) => !t.archivedAt && !t.scheduleId && t.kind !== "lumo");
    const { groups: projects } = projectGroups(workspaces, visible, sessionBusy, activity);
    const projectSessions = new Map(
      projects.map(({ workspace, sessions }) => [
        "workspace:" + workspace.id,
        sessions.filter((session) => !session.pinnedAt),
      ]),
    );
    const recent = [...visible].sort((a, b) => activity(b) - activity(a));
    return { visible, projects, recent, projectSessions };
  }, [sessions, workspaces]);
  const pinned = manualOrder(
    visible.filter((t) => t.pinnedAt).sort((a, b) => b.pinnedAt! - a.pinnedAt!),
    (chat) => chat.id,
    orders.pinnedChats,
  );
  const runningSessionKey = JSON.stringify(
    [...projectSessions]
      .map(([scope, sessions]) => [
        scope,
        sessions.filter(sessionBusy).map((session) => session.id),
      ])
      .filter(([, ids]) => ids.length),
  );
  useLayoutEffect(() => {
    setOrders((current) => {
      const next = retainRunningSessionOrders(projectSessions, current);
      if (next === current) return current;
      try {
        localStorage.setItem(orderKey, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, [runningSessionKey]);
  const sortedProjects = [
    ...manualOrder(
      projects.filter(({ workspace }) => workspace.pinnedAt),
      (p) => p.workspace.id,
      orders.pinnedProjects,
    ),
    ...manualOrder(
      projects.filter(({ workspace }) => !workspace.pinnedAt),
      (p) => p.workspace.id,
      orders.projects,
    ),
  ];
  const runningProjects = new Set(
    projects
      .filter((project) => project.sessions.some(sessionBusy))
      .map((project) => project.workspace.id),
  );
  const runningProjectKey = JSON.stringify([...runningProjects].sort());
  useLayoutEffect(() => {
    const started = new Set(
      [...runningProjects].filter((id) => !previousRunningProjects.current.has(id)),
    );
    previousRunningProjects.current = runningProjects;
    if (!started.size) return;
    // Promote once when work starts, including projects with a manual order.
    // Persist the displayed order so completion and remounts keep it in place.
    setOrders((current) => {
      const next = { ...current };
      for (const scope of ["pinnedProjects", "projects"] as const) {
        const ordered = manualOrder(
          projects.filter(({ workspace }) => !!workspace.pinnedAt === (scope === "pinnedProjects")),
          (project) => project.workspace.id,
          current[scope],
        );
        next[scope] = [
          ...ordered.filter((project) => started.has(project.workspace.id)),
          ...ordered.filter((project) => !started.has(project.workspace.id)),
        ].map((project) => project.workspace.id);
      }
      try {
        localStorage.setItem(orderKey, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, [runningProjectKey]);
  const projectOrders = {
    pinnedProjects: sortedProjects
      .filter(({ workspace }) => workspace.pinnedAt)
      .map((p) => p.workspace.id),
    projects: sortedProjects
      .filter(({ workspace }) => !workspace.pinnedAt)
      .map((p) => p.workspace.id),
  };
  const workspaceById = useMemo(
    () => new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    [workspaces],
  );
  const row = (session: NavigationSession) => {
    const resultAt = session.result?.at ?? session.completedAt ?? 0;
    const unseen =
      !session.busy &&
      !session.approval &&
      !session.result?.viewed &&
      resultAt > Math.max(completionViews.since, completionViews.viewed[session.id] || 0);
    return (
      <SessionRow
        key={session.id}
        session={session}
        project={workspaceById.get(session.workspaceId)}
        active={activeId === session.id}
        onSelect={onSelect}
        unseenResult={unseen ? (session.result?.kind ?? "completed") : undefined}
        onViewResult={viewResult}
      />
    );
  };
  const orderForScope = (scope: string) => {
    if (scope === "pinnedProjects" || scope === "projects") return projectOrders[scope];
    if (scope === "pinnedChats") return pinned.map((chat) => chat.id);
    return orderProjectSessions(projectSessions.get(scope) || [], orders[scope]).map(
      (chat) => chat.id,
    );
  };
  const move = (
    scope: string,
    sourceId: string,
    targetId: string,
    after: boolean,
    order = orderForScope(scope),
  ) => {
    if (sourceId === targetId || !order.includes(sourceId) || !order.includes(targetId)) return;
    const next = order.filter((id) => id !== sourceId);
    next.splice(next.indexOf(targetId) + Number(after), 0, sourceId);
    const chats = projectSessions.get(scope);
    const normalized = chats ? orderProjectSessions(chats, next).map((chat) => chat.id) : next;
    if (normalized.some((id, index) => id !== order[index])) saveOrder(scope, normalized);
  };
  const moveAdjacent = (scope: string, id: string, down: boolean) => {
    const order = orderForScope(scope);
    const index = order.indexOf(id);
    const neighbor = order[index + (down ? 1 : -1)];
    if (index >= 0 && neighbor) move(scope, id, neighbor, down, order);
  };
  const paintTarget = (list: HTMLElement, current: SortGesture) => {
    const next = dropTarget(list, current);
    setTarget((previous) =>
      previous?.id === next?.id &&
      previous?.scope === next?.scope &&
      previous?.after === next?.after
        ? previous
        : next,
    );
  };
  const updateDrag = () => {
    dragFrame.current = 0;
    const list = listRef.current;
    const current = gesture.current;
    if (!list || !current?.started) return;
    const { left, right, top, bottom } = list.getBoundingClientRect();
    const composer = sessionDropTarget(current);
    if (composerHover.current !== composer) {
      composerHover.current?.removeAttribute("data-session-drag-over");
      composer?.setAttribute("data-session-drag-over", "");
      composerHover.current = composer || null;
    }
    const preview = ghost.current;
    if (preview) {
      const x =
        current.sessionId && (current.x < left || current.x > right)
          ? current.x - current.offsetX - current.source.getBoundingClientRect().left
          : 0;
      const y = Math.max(
        4,
        Math.min(current.y - current.offsetY, window.innerHeight - preview.offsetHeight - 4),
      );
      preview.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      preview.toggleAttribute(
        "data-outside",
        !composer &&
          (current.x < left || current.x > right || current.y < top || current.y > bottom),
      );
    }
    paintTarget(list, current);
    if (current.x < left || current.x > right || current.y < top || current.y > bottom) return;
    const movement = current.y < top + 32 ? -9 : current.y > bottom - 32 ? 9 : 0;
    if (!movement) return;
    const previous = list.scrollTop;
    list.scrollTop += movement;
    if (list.scrollTop !== previous) dragFrame.current = requestAnimationFrame(updateDrag);
  };
  const stopDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointer) return;
    gesture.current = null;
    cancelAnimationFrame(dragFrame.current);
    dragFrame.current = 0;
    composerHover.current?.removeAttribute("data-session-drag-over");
    composerHover.current = null;
    if (!current.started) return;
    setSource(null);
    setTarget(null);
    if (commit) {
      current.x = event.clientX;
      current.y = event.clientY;
      const destination = dropTarget(event.currentTarget, current);
      if (destination) move(destination.scope, current.id, destination.id, destination.after);
      else
        sessionDropTarget(current)?.dispatchEvent(
          new CustomEvent(SESSION_DROP_EVENT, { detail: current.sessionId }),
        );
    }
  };
  return (
    <SortContext.Provider value={{ source, target, moveAdjacent }}>
      <div className="project-section-title">
        <UiButton
          className="list-caption project-section-toggle"
          aria-controls={projectsId}
          aria-expanded={projectsOpen}
          onClick={() => setProjectsOpen((v) => !v)}
        >
          {translate("项目 ", "Projects ")}
          {projectsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </UiButton>
        <UiButton
          className="icon-button project-add"
          aria-label={translate("添加项目", "Add project")}
          title={translate("添加项目", "Add project")}
          onClick={onAddProject}
        >
          <Plus size={14} />
        </UiButton>
      </div>
      <div
        className={`chat-list${source ? " sidebar-sorting" : ""}`}
        ref={listRef}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          suppressClick.current = false;
          const hit = event.target as Element;
          if (
            hit.closest(
              "input,textarea,[contenteditable=true],.session-row-actions,.project-new-chat",
            )
          )
            return;
          const button = hit.closest("button");
          if (button && !button.matches(".project-heading,.chat-open")) return;
          const row = hit.closest<HTMLElement>(".sidebar-sort-row");
          if (!row) return;
          const bounds = row.getBoundingClientRect();
          const session = button?.matches(".chat-open")
            ? useHub.getState().sessions.find((session) => session.id === row.dataset.sortId)
            : undefined;
          gesture.current = {
            source: row,
            scope: row.dataset.sortScope!,
            id: row.dataset.sortId!,
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            offsetX: event.clientX - bounds.left,
            offsetY: event.clientY - bounds.top,
            sessionId: session && canReferenceSession(session) ? session.id : undefined,
            started: false,
          };
        }}
        onPointerMove={(event) => {
          const current = gesture.current;
          if (!current || current.pointer !== event.pointerId) return;
          if (!event.buttons && event.pointerType === "mouse") {
            stopDrag(event, false);
            return;
          }
          if (!current.started) {
            if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            current.started = true;
            suppressClick.current = true;
            setSource(current.source);
          }
          current.x = event.clientX;
          current.y = event.clientY;
          if (!dragFrame.current) dragFrame.current = requestAnimationFrame(updateDrag);
        }}
        onPointerUp={(event) => stopDrag(event, true)}
        onPointerCancel={(event) => stopDrag(event, false)}
        onLostPointerCapture={(event) => stopDrag(event, false)}
        onPointerLeave={(event) => {
          if (!gesture.current?.started) stopDrag(event, false);
        }}
        onClickCapture={(event) => {
          if (!suppressClick.current || event.detail === 0) return;
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {!!pinned.length && (
          <section aria-label={translate("固定会话", "Pin session")}>
            <div className="list-caption">
              <Pin size={12} />
              {translate("固定", "Pinned")}
            </div>
            {pinned.map((chat) => (
              <SortableRow key={chat.id} id={chat.id} scope="pinnedChats" label={chat.name}>
                {row(chat)}
              </SortableRow>
            ))}
          </section>
        )}
        <section
          id={projectsId}
          className="project-section"
          aria-label={translate("项目会话", "Project sessions")}
        >
          {projectsOpen &&
            sortedProjects.map(({ workspace: w }) => {
              const isRemote = !!computerReference(w.id);
              const open = !collapsed.includes(w.id);
              const all = showAll.includes(w.id);
              const projectScope = w.pinnedAt ? "pinnedProjects" : "projects";
              const chatScope = "workspace:" + w.id;
              const chats = orderProjectSessions(
                projectSessions.get(chatScope) || [],
                orders[chatScope],
              );
              return (
                <section
                  key={w.id}
                  className="project-group"
                  aria-label={translate("{0} 的会话", "Sessions in {0}", w.name)}
                >
                  <SortableRow id={w.id} scope={projectScope} label={w.name}>
                    <SessionProjectContext project={w}>
                      <div className="project-heading-row">
                        <UiButton
                          className="project-heading"
                          aria-expanded={open}
                          aria-haspopup={isRemote ? undefined : "menu"}
                          aria-keyshortcuts={isRemote ? undefined : "Shift+F10 ContextMenu"}
                          onClick={() =>
                            setCollapsed((ids) =>
                              open ? [...ids, w.id] : ids.filter((id) => id !== w.id),
                            )
                          }
                        >
                          <FolderClosed size={16} />
                          <span>{w.name}</span>
                          {w.pinnedAt && <Pin size={12} />}
                        </UiButton>
                        <UiButton
                          className="icon-button project-new-chat"
                          title={translate("在项目中新建会话", "New session in project")}
                          aria-label={translate("在 {0} 中新建会话", "New session in {0}", w.name)}
                          onClick={() => {
                            if (isRemote) newComputerSession(w.id);
                            else {
                              useHub.getState().newSession("single", w.id);
                              void useHub.getState().scan();
                            }
                          }}
                        >
                          <Plus size={14} />
                        </UiButton>
                      </div>
                    </SessionProjectContext>
                  </SortableRow>
                  {open && (
                    <div className="project-chats">
                      {(all ? chats : chats.slice(0, 5)).map((chat) => (
                        <SortableRow key={chat.id} id={chat.id} scope={chatScope} label={chat.name}>
                          {row(chat)}
                        </SortableRow>
                      ))}
                      {chats.length > 5 && (
                        <UiButton
                          className="project-show-more"
                          onClick={() =>
                            setShowAll((ids) =>
                              all ? ids.filter((id) => id !== w.id) : [...ids, w.id],
                            )
                          }
                        >
                          {all ? translate("收起", "Collapse") : translate("展开显示", "Show more")}
                        </UiButton>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
        </section>
        {recent.length > 0 && (
          <section aria-label={translate("最近会话", "Recent sessions")}>
            <div className="list-caption">{translate("最近", "Recent")}</div>
            {(showAllRecent ? recent : recent.slice(0, recentLimit)).map((chat) => (
              <SortableRow key={chat.id} id={chat.id} scope="recentChats" label={chat.name}>
                {row(chat)}
              </SortableRow>
            ))}
            {recent.length > recentLimit && (
              <UiButton
                className="project-show-more recent-show-more"
                aria-expanded={showAllRecent}
                onClick={() => setShowAllRecent((value) => !value)}
              >
                {showAllRecent
                  ? translate("收起最近会话", "Show fewer recent sessions")
                  : translate("展开最近会话", "Show all recent sessions")}
              </UiButton>
            )}
          </section>
        )}
      </div>
      {source &&
        createPortal(
          <div
            ref={ghost}
            className="sidebar-sort-preview"
            aria-hidden="true"
            style={{
              left: source.getBoundingClientRect().left,
              width: source.offsetWidth,
              transform: `translate3d(0, ${(gesture.current?.y ?? 0) - (gesture.current?.offsetY ?? 0)}px, 0)`,
            }}
          >
            <span>{source.dataset.sortLabel}</span>
          </div>,
          document.body,
        )}
    </SortContext.Provider>
  );
});

const SessionRow = memo(function SessionRow({
  session: t,
  project,
  active,
  onSelect,
  unseenResult,
  onViewResult,
}: {
  session: NavigationSession;
  project?: Workspace;
  active: boolean;
  onSelect: (id: string) => void;
  unseenResult?: "completed" | "error";
  onViewResult: (session: NavigationSession, active: boolean) => void;
}) {
  useLocale();
  const localSingle = t.mode === "single" && !computerReference(t.id);
  const boundRoleId = useHub((state) =>
    localSingle
      ? t.taskRoleId ||
        t.fixedRoleId ||
        (!t.kind ? roleForConversation(state.roleRecords, t.id, t.workspaceId) : undefined)
      : undefined,
  );
  const composerRoleId = useComposerRoleId(
    localSingle && !t.kind && !boundRoleId ? t.id : undefined,
  );
  const roleId = boundRoleId || composerRoleId;
  const role = useHub((state) =>
    roleId ? state.roles.find((entry) => entry.id === roleId) : undefined,
  );
  const roleLabel = roleId
    ? role
      ? translate("执行角色 · {0}", "Execution role · {0}", role.name)
      : translate("角色已移除", "Role removed")
    : undefined;
  const approval = t.approval;
  const busy = !approval && t.busy;
  const Indicator = approval ? ShieldAlert : busy ? Loader2 : t.mode === "team" ? Users : null;
  const description =
    unseenResult === "completed"
      ? translate("执行完成，未查看", "Run complete and unread")
      : unseenResult === "error"
        ? translate("执行异常，未查看", "Run failed and unread")
        : undefined;
  return (
    <SessionScopeContext session={t} project={project}>
      <div className={`chat-item ${active ? "active" : ""}`}>
        <UiButton
          className="chat-open"
          aria-current={active ? "page" : undefined}
          aria-description={[roleLabel, description].filter(Boolean).join(" · ") || undefined}
          title={description}
          onClick={() => {
            onViewResult(t, active);
            onSelect(t.id);
          }}
        >
          <span className="chat-name">{t.name}</span>
          {t.computerName && (
            <span className="computer-row-source" title={t.computerName}>
              {t.computerName}
            </span>
          )}
          {unseenResult ? (
            <span className={`session-status session-${unseenResult}`} aria-hidden />
          ) : (
            Indicator && (
              <Indicator
                size={14}
                className={`session-status ${approval ? "session-approval" : busy ? "spin session-loading" : ""}`}
                aria-label={
                  approval
                    ? translate("等待授权", "Awaiting approval")
                    : busy
                      ? translate("任务执行中", "Task running")
                      : translate("团队协作", "Team collaboration")
                }
              />
            )
          )}
          {roleLabel && (
            <span className="session-status session-role-avatar" title={roleLabel} aria-hidden>
              {role ? (
                <Avatar name={role.name} avatar={role.avatar} size={14} />
              ) : (
                <UserRound size={14} />
              )}
            </span>
          )}
        </UiButton>
        <div className="session-row-actions">
          <UiButton
            className="icon-button"
            title={
              t.pinnedAt
                ? translate("取消固定", "Unpin session")
                : translate("固定会话", "Pin session")
            }
            aria-label={`${t.pinnedAt ? translate("取消固定", "Unpin session") : translate("固定会话", "Pin session")} ${t.name}`}
            onClick={() => {
              if (computerReference(t.id))
                void manageComputerSession(t.id, "pin").catch((error) =>
                  useHub.getState().notify(errorText(error)),
                );
              else useHub.getState().pinSession(t.id);
            }}
          >
            {t.pinnedAt ? <PinOff size={13} /> : <Pin size={13} />}
          </UiButton>
          <UiButton
            className="icon-button"
            title={translate("归档会话", "Archived sessions")}
            aria-label={translate("归档会话 {0}", "Archive session {0}", t.name)}
            onClick={() => {
              if (computerReference(t.id))
                void manageComputerSession(t.id, "archive").catch((error) =>
                  useHub.getState().notify(errorText(error)),
                );
              else useHub.getState().archiveSession(t.id);
            }}
          >
            <Archive size={13} />
          </UiButton>
        </div>
      </div>
    </SessionScopeContext>
  );
});

function SessionProjectContext({ project, children }: { project: Workspace; children: ReactNode }) {
  return computerReference(project.id) ? (
    <>{children}</>
  ) : (
    <ProjectContext project={project}>{children}</ProjectContext>
  );
}
function SessionScopeContext({
  session,
  project,
  children,
}: {
  session: NavigationSession;
  project?: Workspace;
  children: ReactNode;
}) {
  return computerReference(session.id) ? (
    <ComputerSessionContext session={session}>{children}</ComputerSessionContext>
  ) : (
    <SessionContext session={session} project={project}>
      {children}
    </SessionContext>
  );
}
