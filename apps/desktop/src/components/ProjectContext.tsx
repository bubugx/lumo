import { openProjectEditor } from "../lib/project-editor";
import { useRef, useState, type ReactNode } from "react";
import * as Context from "@radix-ui/react-context-menu";
import { Archive, FolderPen, FolderOpen, Pin, PinOff, Trash2 } from "lucide-react";
import type { Workspace } from "../lib/types";
import { useHub } from "../lib/store";
import { openProject } from "../lib/project-apps";
import { useScopeDismiss } from "../lib/overlay-scope";

export function ProjectContext({ project, children }: { project: Workspace; children: ReactNode }) {
  const pending = useRef<(() => void) | null>(null);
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
      <Context.Trigger asChild>{children}</Context.Trigger>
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
