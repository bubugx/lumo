import { t as translate } from "../lib/i18n";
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
          aria-label={translate("项目操作", "Project operations")}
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
            <span>
              {project.pinnedAt
                ? translate("取消固定项目", "ProjectContext unpin project")
                : translate("固定项目到顶部", "ProjectContext pin project to top")}
            </span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() =>
              action(() => void openProjectEditor(project.id, undefined, { renameOnly: true }))
            }
          >
            <Pencil size={15} />
            <span>{translate("重命名项目…", "ProjectContext rename project…")}</span>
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
            <span>{translate("编辑项目…", "Edit Item...")}</span>
          </Context.Item>
          <Context.Item
            className="menu-item session-menu-item"
            onSelect={() => action(() => void openProject(project.path, "folder"))}
          >
            <FolderOpen size={15} />
            <span>{translate("在文件夹中打开", "Open in folder")}</span>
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
            <span>{translate("查看项目归档会话", "ProjectContext view archived project sessions")}</span>
          </Context.Item>
          <Context.Separator className="menu-separator" />
          <Context.Item
            className="menu-item session-menu-item danger"
            onSelect={() =>
              action(() => {
                patch({ hidden: true });
                useHub
                  .getState()
                  .notify(
                    translate(
                      "项目已从列表移除，文件与会话仍保留",
                      "Items have been removed from the list and the document address remains",
                    ),
                  );
              })
            }
          >
            <Trash2 size={15} />
            <span>{translate("从列表移除项目", "ProjectContext remove project from list")}</span>
          </Context.Item>
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
