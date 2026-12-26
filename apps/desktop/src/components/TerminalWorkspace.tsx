import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { ChevronDown, Columns2, List, Plus, Rows2, Terminal, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { TerminalPane } from "./TerminalPane";
import { ToolIconButton } from "./Tooltip";
import "../terminal-workspace.less";

type Shell = { id: string; group: string; title: string };

export function TerminalWorkspace({
  cwd,
  sessionId,
  terminalId,
  visible,
  heading = translate("交互终端", "Interactive terminal"),
  onCollapse,
}: {
  cwd: string;
  sessionId?: string;
  terminalId: string;
  visible: boolean;
  heading?: string;
  onCollapse?: () => void;
}) {
  const [shells, setShells] = useState<Shell[]>([
    { id: terminalId, group: terminalId, title: translate("终端 1", "Terminal 1") },
  ]);
  const [active, setActive] = useState(terminalId);
  const [directions, setDirections] = useState<Record<string, "row" | "column">>({});
  const [showList, setShowList] = useState(true);
  const serial = useRef(1);
  const group = shells.find((shell) => shell.id === active)?.group;
  const members = shells.filter((shell) => shell.group === group);
  const add = (direction?: "row" | "column") => {
    const id = crypto.randomUUID();
    const nextGroup = direction && group ? group : id;
    const title = translate("终端 {0}", "In terminal workspace, terminal {0}.", ++serial.current);
    setShells((items) => [...items, { id, group: nextGroup, title }]);
    if (direction) setDirections((items) => ({ ...items, [nextGroup]: direction }));
    setActive(id);
  };
  const close = (id: string) => {
    const remaining = shells.filter((shell) => shell.id !== id);
    if (active === id)
      setActive(remaining.find((shell) => shell.group === group)?.id || remaining.at(-1)?.id || "");
    setShells(remaining);
  };
  return (
    <div className="terminal-manager">
      <header className="terminal-manager-toolbar">
        <span>{heading}</span>
        <div role="toolbar" aria-label={translate("终端管理", "Terminal management")}>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("新建终端", "TerminalWorkspace new terminal")}
            onClick={() => add()}
          >
            <Plus size={15} />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("左右分栏终端", "In terminal workspace, left and right split terminal.")}
            onClick={() => add("row")}
          >
            <Columns2 size={15} />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("上下分栏终端", "Up and Down Column Terminal")}
            onClick={() => add("column")}
          >
            <Rows2 size={15} />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("终端会话列表", "Terminal session list in Terminal Workspace.")}
            aria-pressed={showList}
            disabled={shells.length < 2}
            onClick={() => setShowList((value) => !value)}
          >
            <List size={15} />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("关闭当前终端", "Close Current Terminal")}
            disabled={!active}
            onClick={() => close(active)}
          >
            <Trash2 size={14} />
          </ToolIconButton>
          {onCollapse && (
            <ToolIconButton
              className="icon-button"
              tooltip={translate("收起项目终端", "Collapse project terminal in File Workbench.")}
              tooltipSide="top"
              onClick={onCollapse}
            >
              <ChevronDown size={15} />
            </ToolIconButton>
          )}
        </div>
      </header>
      <div className="terminal-manager-body">
        <div className="terminal-panes" data-direction={directions[group || ""] || "row"}>
          {shells.map((shell) => (
            <section
              key={shell.id}
              className="terminal-session"
              data-terminal-id={shell.id}
              data-active={shell.id === active || undefined}
              hidden={shell.group !== group}
              aria-label={shell.title}
              onPointerDownCapture={() => setActive(shell.id)}
            >
              {members.length > 1 && (
                <header>
                  <span>{shell.title}</span>
                  <ToolIconButton
                    className="icon-button"
                    tooltip={translate("关闭{0}", "Close {0}", shell.title)}
                    onClick={() => close(shell.id)}
                  >
                    <X size={13} />
                  </ToolIconButton>
                </header>
              )}
              <TerminalPane
                cwd={cwd}
                terminalId={shell.id}
                sessionId={sessionId}
                visible={visible && shell.group === group}
                closeOnUnmount
                onTitle={(title) => {
                  if (title.trim())
                    setShells((items) =>
                      items.map((item) =>
                        item.id === shell.id && item.title !== title ? { ...item, title } : item,
                      ),
                    );
                }}
              />
            </section>
          ))}
          {!shells.length && (
            <div className="terminal-manager-empty">
              <Terminal size={22} />
              <span>{translate("没有打开的终端", "No terminal opened")}</span>
              <Button onClick={() => add()}>{translate("新建终端", "TerminalWorkspace new terminal")}</Button>
            </div>
          )}
        </div>
        {showList && shells.length > 1 && (
          <aside
            className="terminal-session-list"
            aria-label={translate("终端会话列表", "Terminal session list in Terminal Workspace.")}
          >
            {shells.map((shell) => (
              <div
                key={shell.id}
                data-terminal-id={shell.id}
                data-active={shell.id === active || undefined}
              >
                <Button
                  aria-pressed={shell.id === active}
                  aria-label={translate("切换到{0}", "Switch to {0}", shell.title)}
                  onClick={() => setActive(shell.id)}
                >
                  <Terminal size={13} />
                  <span>{shell.title}</span>
                  {shells.filter((item) => item.group === shell.group).length > 1 && (
                    <Columns2 size={12} />
                  )}
                </Button>
                <ToolIconButton
                  className="icon-button"
                  tooltip={translate("关闭{0}", "Close {0}", shell.title)}
                  onClick={() => close(shell.id)}
                >
                  <X size={12} />
                </ToolIconButton>
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );
}
