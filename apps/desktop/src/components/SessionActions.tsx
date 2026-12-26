import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useRef, useState, type ReactNode } from "react";
import * as Context from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Code2,
  FolderOpen,
  GitFork,
  Loader2,
  ListTodo,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Terminal,
  Server,
  Trash2,
} from "lucide-react";
import type { Session, Workspace } from "../lib/types";
import { useHub } from "../lib/store";
import { sessionBusy } from "../lib/sessions";
import { requestSessionTask, useTaskInbox } from "../lib/task-inbox";
import { useProjectApps, openProject } from "../lib/project-apps";
import { useOverlayScope, useScopeDismiss } from "../lib/overlay-scope";
export type SessionDialog = { kind: "rename" | "delete" | "deployment"; id: string };
type SessionActionTarget = Pick<Session, "id" | "name" | "pinnedAt" | "archivedAt">;
function Actions({
  session,
  project,
  context,
  action,
  taskTrigger,
}: {
  session: SessionActionTarget;
  project?: Workspace;
  context?: boolean;
  action: (fn: () => void) => void;
  taskTrigger: () => HTMLElement | null;
}) {
  const M = context ? Context : Dropdown;
  const s = useHub.getState();
  const apps = useProjectApps();
  const linkedTask = useTaskInbox((state) =>
    state.page.items.find((item) => item.sessionId === session.id),
  );
  const busy = useHub((state) => {
    const current = state.sessions.find((item) => item.id === session.id);
    return !!current && sessionBusy(current);
  });
  return (
    <>
      {!session.archivedAt && (
        <M.Item
          className="menu-item session-menu-item"
          onSelect={() => action(() => requestSessionTask(session.id, undefined, taskTrigger()))}
        >
          <ListTodo size={15} />
          <span>
            {linkedTask
              ? translate("查看关联任务", "View Associated Task")
              : translate("跟进为任务…", "Follow up on the mission...")}
          </span>
        </M.Item>
      )}
      <M.Item
        className="menu-item session-menu-item"
        onSelect={() =>
          action(() =>
            window.dispatchEvent(
              new CustomEvent("lumo:session-dialog", {
                detail: { kind: "rename", id: session.id },
              }),
            ),
          )
        }
      >
        <Pencil size={15} />
        <span>{translate("重命名", "Rename")}</span>
      </M.Item>
      <M.Item
        className="menu-item session-menu-item"
        onSelect={() => action(() => s.pinSession(session.id))}
      >
        <PinIcon pinned={!!session.pinnedAt} />
        <span>
          {session.pinnedAt
            ? translate("取消固定", "Unpin session")
            : translate("固定会话", "Pin session")}
        </span>
      </M.Item>
      <M.Item
        className="menu-item session-menu-item"
        onSelect={() =>
          action(() =>
            window.dispatchEvent(
              new CustomEvent("lumo:session-dialog", {
                detail: { kind: "deployment", id: session.id },
              }),
            ),
          )
        }
      >
        <Server size={15} />
        <span>{translate("查看部署环境", "View deployment environment")}</span>
      </M.Item>
      {project && (
        <M.Sub>
          <M.SubTrigger className="menu-item session-menu-item">
            <FolderIcon />
            <span>{translate("打开项目", "Open project")}</span>
            <ChevronRight size={14} />
          </M.SubTrigger>
          <M.Portal>
            <M.SubContent
              className="menu-content session-menu"
              sideOffset={5}
              collisionPadding={10}
            >
              {apps.loading && (
                <div className="project-menu-hint">
                  <Loader2 size={14} className="spin" />
                  {translate("检测本机应用…", "Test the mainframe application...")}
                </div>
              )}
              {apps.apps.map((app) => (
                <M.Item
                  className="menu-item session-menu-item"
                  key={app.id}
                  onSelect={() => action(() => void openProject(project.path, app.id))}
                >
                  {app.kind === "terminal" ? <Terminal size={15} /> : <Code2 size={15} />}
                  <span>{app.name}</span>
                </M.Item>
              ))}
              {!apps.loading && !apps.apps.length && (
                <div className="project-menu-hint">
                  {apps.error ||
                    translate("未检测到可用应用", "Available applications not detected")}
                </div>
              )}
            </M.SubContent>
          </M.Portal>
        </M.Sub>
      )}
      <M.Separator className="menu-separator" />
      <M.Item
        className="menu-item session-menu-item"
        onSelect={() => action(() => s.forkSession(session.id))}
      >
        <GitFork size={15} />
        <span>{translate("分叉为新会话", "Fork to New Session")}</span>
      </M.Item>
      <M.Separator className="menu-separator" />
      <M.Item
        className="menu-item session-menu-item"
        onSelect={() => action(() => s.archiveSession(session.id, !session.archivedAt))}
      >
        {session.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}
        <span>
          {session.archivedAt
            ? translate("恢复会话", "Restore Session")
            : translate("归档会话", "Archived sessions")}
        </span>
      </M.Item>
      <M.Item
        className="menu-item session-menu-item danger"
        disabled={busy}
        onSelect={() =>
          action(() =>
            window.dispatchEvent(
              new CustomEvent("lumo:session-dialog", {
                detail: { kind: "delete", id: session.id },
              }),
            ),
          )
        }
      >
        <Trash2 size={15} />
        <span>{translate("永久删除", "Delete permanently")}</span>
      </M.Item>
    </>
  );
}
const FolderIcon = () => <FolderOpen size={15} />;
const PinIcon = ({ pinned }: { pinned: boolean }) =>
  pinned ? <PinOff size={15} /> : <Pin size={15} />;
export function SessionContext({
  session,
  project,
  children,
}: {
  session: SessionActionTarget;
  project?: Workspace;
  children: ReactNode;
}) {
  const pending = useRef<(() => void) | null>(null);
  const pointer = useRef({ x: -1, y: -1 });
  const trigger = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useScopeDismiss(() => {
    pending.current = null;
    setOpen(false);
  });
  return (
    <Context.Root
      open={open}
      onOpenChange={(open) => {
        setOpen(open);
        if (open && project) void useProjectApps.getState().refresh();
      }}
    >
      <Context.Trigger
        ref={trigger}
        asChild
        onPointerDownCapture={(event) => {
          pointer.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMoveCapture={(event) => {
          pointer.current = { x: event.clientX, y: event.clientY };
        }}
        onContextMenu={(event) => {
          const trigger = event.currentTarget;
          const rect = trigger.getBoundingClientRect();
          const inside = (point: { x: number; y: number }) =>
            point.x >= rect.left &&
            point.x <= rect.right &&
            point.y >= rect.top &&
            point.y <= rect.bottom;
          if (inside({ x: event.clientX, y: event.clientY })) return;

          // Some native/keyboard context-menu events have no pointer coordinates.
          // Give Radix a valid anchor before it opens, preserving its collision
          // handling and keyboard/dismissal behavior instead of anchoring at 0,0.
          event.preventDefault();
          const point = inside(pointer.current)
            ? pointer.current
            : {
                x: rect.left + Math.min(24, rect.width / 2),
                y: rect.top + rect.height / 2,
              };
          trigger.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: point.x,
              clientY: point.y,
            }),
          );
        }}
      >
        {children}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content session-menu"
          collisionPadding={10}
          onCloseAutoFocus={(event) => {
            if (pending.current) {
              event.preventDefault();
              const fn = pending.current;
              pending.current = null;
              setTimeout(fn, 0);
            }
          }}
        >
          <Actions
            context
            session={session}
            project={project}
            taskTrigger={() =>
              trigger.current?.querySelector<HTMLElement>("button, [tabindex]") || trigger.current
            }
            action={(fn) => {
              pending.current = fn;
            }}
          />
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
export function SessionMore({
  session,
  project,
}: {
  session: SessionActionTarget;
  project?: Workspace;
}) {
  const pending = useRef<(() => void) | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const scope = useOverlayScope();
  return (
    <Dropdown.Root
      key={scope}
      onOpenChange={(open) => {
        if (open && project) void useProjectApps.getState().refresh();
      }}
    >
      <Dropdown.Trigger asChild>
        <UiButton
          ref={trigger}
          className="icon-button session-more"
          aria-label={translate("会话操作 {0}", "Session Operation {0}", session.name)}
          title={translate("会话操作", "Session Operation")}
        >
          <MoreHorizontal size={16} />
        </UiButton>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="menu-content session-menu"
          align="end"
          sideOffset={5}
          collisionPadding={10}
          onCloseAutoFocus={(event) => {
            if (pending.current) {
              event.preventDefault();
              const fn = pending.current;
              pending.current = null;
              setTimeout(fn, 0);
            }
          }}
        >
          <Actions
            session={session}
            project={project}
            taskTrigger={() => trigger.current}
            action={(fn) => {
              pending.current = fn;
            }}
          />
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
