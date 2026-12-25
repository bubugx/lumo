import { openProjectEditor } from "../lib/project-editor";
import { useRef, useState, type ReactNode } from "react";
import * as Context from "@radix-ui/react-context-menu";
import { Archive, FolderPen, FolderOpen, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { Workspace } from "../lib/types";
import { useHub } from "../lib/store";
import { openProject } from "../lib/project-apps";
import { useScopeDismiss } from "../lib/overlay-scope";

function openAt(element: Element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  if (!width || !height) return;
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left + Math.min(24, width / 2),
      clientY: top + height / 2,
    }),
  );
}

export function ProjectContext({ project, children }: { project: Workspace; children: ReactNode }) {
  const pending = useRef<(() => void) | null>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  useScopeDismiss(() => {
    pending.current = null;
    setOpen(false);
  });
  const action = (fn: () => void) => {
    pending.current = fn;
  };
  const patch = (data: Partial<Workspace>) => {
    const hub = useHub.getState();
    hub.update({
      workspaces: hub.workspaces.map((w) => (w.id === project.id ? { ...w, ...data } : w)),
    });
  };
  return (
    <Context.Root open={open} onOpenChange={setOpen}>
      <Context.Trigger
        asChild
        onContextMenu={(event) => {
          const row = event.currentTarget;
          const button = event.target instanceof Element && event.target.closest("button");
          invoker.current = button || row.querySelector("button");
          if (event.clientX || event.clientY) return;
          event.preventDefault();
          openAt(invoker.current || row);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          if (!(event.target instanceof HTMLElement)) return;
          event.preventDefault();
          event.stopPropagation();
          openAt(event.target);
        }}
      >
        {children}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content session-menu"
          aria-label="项目操作"
          collisionPadding={10}
          onCloseAutoFocus={(event) => {
            if (pending.current) {
              event.preventDefault();
              const fn = pending.current;
              pending.current = null;
              invoker.current?.focus({ preventScroll: true });
              setTimeout(fn, 0);
            }
          }}
        >
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() =>
              action(() => patch({ pinnedAt: project.pinnedAt ? undefined : Date.now() }))
            }
          >
            {project.pinnedAt ? <PinOff size={15} /> : <Pin size={15} />}
            <span>{project.pinnedAt ? "取消固定项目" : "固定项目到顶部"}</span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() =>
              action(() => void openProjectEditor(project.id, undefined, { renameOnly: true }))
            }
          >
            <Pencil size={15} />
            <span>重命名项目…</span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() =>
              action(() => {
                void openProjectEditor(project.id);
              })
            }
          >
            <FolderPen size={15} />
            <span>编辑项目…</span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() => action(() => void openProject(project.path, "folder"))}
          >
            <FolderOpen size={15} />
            <span>在文件夹中打开</span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() =>
              action(() =>
                useHub.getState().update({ archiveWorkspaceId: project.id, page: "settings" }),
              )
            }
          >
            <Archive size={15} />
            <span>查看项目归档会话</span>
          </Context.Item>
          <Context.Separator className="menu-separator" />
          <Context.Item
            className="menu-item session-menu-item danger"
            onSelect={() =>
              action(() => {
                patch({ hidden: true });
                useHub.getState().notify("项目已从列表移除，文件与会话仍保留");
              })
            }
          >
            <Trash2 size={15} />
            <span>从列表移除项目</span>
          </Context.Item>
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
