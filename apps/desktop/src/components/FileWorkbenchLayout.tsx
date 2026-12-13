import { Button } from "@lumo/ui";
import { FileCode2, FolderTree, GripVertical, RotateCcw, Terminal, X } from "lucide-react";
import { useRef, useState, type PointerEvent } from "react";
import {
  defaultFileWorkbenchLayout,
  moveFileWorkbenchModule,
  type FileWorkbenchLayout,
  type FileWorkbenchModule,
  type FileWorkbenchPosition,
} from "../lib/file-workbench-layout";
import { ToolIconButton } from "./Tooltip";

const names = { files: "文件列表", terminal: "终端" };
const positions = { left: "左侧", right: "右侧", bottom: "下方" };

export function FileWorkbenchLayoutEditor({
  layout,
  onChange,
  onClose,
}: {
  layout: FileWorkbenchLayout;
  onChange: (layout: FileWorkbenchLayout) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<FileWorkbenchModule>();
  const [target, setTarget] = useState<FileWorkbenchPosition>();
  const [notice, setNotice] = useState("");
  const drag = useRef<
    { x: number; y: number; moved: boolean; module: FileWorkbenchModule } | undefined
  >(undefined);
  const skipClick = useRef(false);
  const place = (module: FileWorkbenchModule, position: FileWorkbenchPosition) => {
    onChange(moveFileWorkbenchModule(layout, module, position));
    setNotice(`${names[module]}已移至${positions[position]}`);
    setSelected(undefined);
    setTarget(undefined);
  };
  const destination = (event: PointerEvent) => {
    const position = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-layout-target]")?.dataset.layoutTarget as
      FileWorkbenchPosition | undefined;
    return selected === "files" && position === "bottom" ? undefined : position;
  };
  const module = (id: FileWorkbenchModule) => (
    <Button
      className="file-layout-module"
      data-module={id}
      aria-pressed={selected === id}
      aria-label={`移动${names[id]}`}
      onClick={() => {
        if (!skipClick.current) setSelected(id);
        skipClick.current = false;
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, moved: false, module: id };
        setSelected(id);
        setTarget(undefined);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        if (Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) > 6)
          drag.current.moved = true;
        if (drag.current.moved) setTarget(destination(event));
      }}
      onPointerUp={(event) => {
        const current = drag.current;
        drag.current = undefined;
        skipClick.current = !!current?.moved;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        const position = destination(event);
        if (current?.moved && position) place(current.module, position);
      }}
      onPointerCancel={() => {
        drag.current = undefined;
        setTarget(undefined);
      }}
    >
      <GripVertical size={14} className="file-layout-grip" />
      {id === "files" ? <FolderTree size={22} /> : <Terminal size={22} />}
      <span>{names[id]}</span>
    </Button>
  );
  return (
    <section
      className="file-layout-customizer"
      aria-label="调整查看器布局"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (selected) {
          setSelected(undefined);
          setTarget(undefined);
        } else onClose();
      }}
    >
      <header>
        <div>
          <strong>调整布局</strong>
          <p>拖动模块到高亮区域，编辑区会自动填满剩余空间</p>
        </div>
        <ToolIconButton
          className="icon-button"
          tooltip="恢复默认布局"
          onClick={() => {
            onChange(defaultFileWorkbenchLayout);
            setSelected(undefined);
          }}
        >
          <RotateCcw size={15} />
        </ToolIconButton>
        <ToolIconButton className="icon-button" tooltip="完成布局调整" onClick={onClose}>
          <X size={16} />
        </ToolIconButton>
      </header>
      <div className="file-layout-board" data-files-side={layout.files} data-selecting={!!selected}>
        <div className="file-layout-editor-area" data-terminal-position={layout.terminal}>
          <div className="file-layout-code">
            <FileCode2 size={28} />
            <span>编辑区</span>
            <i />
            <i />
            <i />
          </div>
          {module("terminal")}
        </div>
        {module("files")}
        {selected && (
          <div className="file-layout-destinations" aria-label={`选择${names[selected]}的位置`}>
            {(["left", "right", "bottom"] as const)
              .filter((position) => selected !== "files" || position !== "bottom")
              .map((position) => (
                <Button
                  key={position}
                  className="file-layout-drop-target"
                  data-layout-target={position}
                  data-highlighted={target === position}
                  onClick={() => place(selected, position)}
                >
                  <span>放到{positions[position]}</span>
                </Button>
              ))}
          </div>
        )}
      </div>
      <footer>
        <span role="status">{notice || "也可以点击模块，再选择目标区域"}</span>
        <Button className="primary" onClick={onClose}>
          完成
        </Button>
      </footer>
    </section>
  );
}
