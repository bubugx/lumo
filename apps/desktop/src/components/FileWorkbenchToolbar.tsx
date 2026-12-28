import { t as translate } from "../lib/i18n";
import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { desktop } from "../lib/bridge";
import { Menu } from "./Select";

type ToolbarProps = {
  modes?: ReactNode;
  extensions?: ReactNode;
  search?: ReactNode;
  reveal?: ReactNode;
  terminal: ReactNode;
  reference?: ReactNode;
  save?: ReactNode;
  refresh: ReactNode;
  empty?: boolean;
};
type Toolbar = { owner: symbol; props: ToolbarProps };
const ToolbarPublisher = createContext<((toolbar: Toolbar) => () => void) | undefined>(undefined);
const ToolbarContent = createContext<ToolbarProps | undefined>(undefined);

export function FileToolbarProvider({ children }: { children: ReactNode }) {
  const [toolbar, setToolbar] = useState<Toolbar>();
  const publish = useCallback((next: Toolbar) => {
    setToolbar(next);
    return () => setToolbar((current) => (current?.owner === next.owner ? undefined : current));
  }, []);
  return (
    <ToolbarPublisher.Provider value={publish}>
      <ToolbarContent.Provider value={toolbar?.props}>{children}</ToolbarContent.Provider>
    </ToolbarPublisher.Provider>
  );
}

// Files publish controls; the header owns one persistent toolbar across file and host changes.
export function FileToolbar(props: ToolbarProps) {
  const publish = useContext(ToolbarPublisher);
  const owner = useRef(Symbol());
  useLayoutEffect(() => publish?.({ owner: owner.current, props }), [publish, props]);
  return null;
}

export function FileToolbarHeader({ children }: { children: ReactNode }) {
  const {
    modes,
    reveal,
    terminal,
    reference,
    save,
    refresh,
    extensions,
    search,
    empty = false,
  } = useContext(ToolbarContent) || {};
  const actions = useRef<HTMLDivElement>(null);
  const modeItems = isValidElement<{ children?: ReactNode }>(modes)
    ? Children.toArray(modes.props.children)
        .filter(isValidElement<{ children?: ReactNode; disabled?: boolean }>)
        .map((mode, index) => ({
          label: translate("查看{0}", "Viewing {0}", mode.props.children),
          disabled: mode.props.disabled,
          onSelect: () =>
            actions.current
              ?.querySelectorAll<HTMLButtonElement>(".workspace-view-modes button")
              [index]?.click(),
        }))
    : [];
  const secondary = [
    {
      key: "reveal",
      label: translate("在文件夹中显示", "Show in folder"),
      node: desktop && reveal,
    },
    { key: "search", label: translate("搜索项目内容", "Search project content"), node: search },
    {
      key: "extensions",
      label: translate("安装和管理 VS Code 扩展", "Install and manage VS Code extensions"),
      node: extensions,
    },
    {
      key: "terminal",
      label: translate("打开或收起项目终端", "Open or collapse project terminal"),
      node: desktop && terminal,
    },
    {
      key: "reference",
      label: translate("将文件添加到会话", "Add File to Session"),
      node: reference,
    },
    {
      key: "refresh",
      label: translate("刷新文件与变更", "Refresh files and changes"),
      node: refresh,
    },
  ].filter((action) => action.node);
  return (
    <div ref={actions} className="workspace-viewer-header" data-empty={empty || undefined}>
      {empty && (
        <span className="workspace-toolbar-label">{translate("文件预览", "File Preview")}</span>
      )}
      {modeItems.length > 0 && (
        <div
          className="workspace-view-modes"
          role="group"
          aria-label={translate("文件显示方式", "File display mode")}
        >
          {modes}
        </div>
      )}
      {secondary.map((action) => (
        <div
          key={action.key}
          className="workspace-viewer-action workspace-secondary-action"
          data-action={action.key}
          data-busy={
            (isValidElement<{ "aria-busy"?: boolean }>(action.node) &&
              action.node.props["aria-busy"]) ||
            undefined
          }
        >
          {action.node}
        </div>
      ))}
      {!empty && (
        <div className="workspace-viewer-action" aria-hidden={!save || undefined}>
          {save}
        </div>
      )}
      {secondary.length > 0 && (
        <span className="workspace-toolbar-overflow">
          <Menu
            label={translate("更多文件操作", "More file operations")}
            items={[
              ...modeItems,
              ...secondary.map((action) => ({
                label: action.label,
                disabled:
                  isValidElement<{ disabled?: boolean }>(action.node) && action.node.props.disabled,
                onSelect: () =>
                  actions.current
                    ?.querySelector<HTMLButtonElement>(`[data-action="${action.key}"] button`)
                    ?.click(),
              })),
            ]}
          />
        </span>
      )}
      {children}
    </div>
  );
}
