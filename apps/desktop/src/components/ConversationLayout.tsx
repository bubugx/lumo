import { useRef, type ReactNode, type RefObject } from "react";
import { ArrowDown, FilePlus2 } from "lucide-react";
import { Button } from "@lumo/ui";
import type { useConversationScroll } from "../lib/use-conversation-scroll";
import type { Session } from "../lib/types";
import { ConversationFindSlot } from "../lib/conversation-find-context";
import { Companion } from "./Companion";
import { QuickStarts } from "./QuickStarts";
import { Select } from "./Select";
import { useConversationShareMode } from "../lib/conversation-share-mode";
import { ShareSelectionHeader, ShareSelectionFooter } from "./ConversationShare";

type Scroll = ReturnType<typeof useConversationScroll>;

export function ConversationWelcome({
  lumo,
  mode,
  onChoose,
}: {
  lumo?: boolean;
  mode?: Session["mode"];
  onChoose: (prompt: string) => void;
}) {
  return (
    <div className="welcome">
      <div className="welcome-mascot">
        <Companion interactive />
      </div>
      <h1>{lumo ? "交给 Lumo 来安排" : mode === "team" ? "让角色协作完成任务" : "想做些什么？"}</h1>
      {lumo && (
        <p className="lumo-welcome-description">
          告诉我你的目标。我会选择项目、安排任务，跟进执行并汇总结果。
        </p>
      )}
      <QuickStarts onChoose={onChoose} />
    </div>
  );
}

export function ConversationModePicker({
  mode = "single",
  disabled,
  teamDisabled,
  onChange,
}: {
  mode?: Session["mode"];
  disabled?: boolean;
  teamDisabled?: boolean;
  onChange: (mode: Session["mode"]) => void;
}) {
  return (
    <Select
      className="conversation-mode"
      label="会话模式"
      value={mode}
      disabled={disabled}
      options={[
        { value: "single", label: "对话模式" },
        { value: "team", label: "角色模式", disabled: teamDisabled },
      ]}
      onValueChange={(value) => onChange(value === "team" ? "team" : "single")}
    />
  );
}

export function ConversationTimeline({
  layout,
  loading,
  sessionId,
  deviceId,
  children,
}: {
  layout: Scroll;
  loading?: boolean;
  sessionId?: string;
  deviceId?: string;
  children: ReactNode;
}) {
  const findSlot = useRef<HTMLDivElement>(null);
  const share = useConversationShareMode(sessionId, deviceId);
  return (
    <ConversationFindSlot.Provider value={findSlot}>
      {share && <ShareSelectionHeader scroll={layout.scroll} />}
      <div className="conversation-find-slot" ref={findSlot} />
      <div className={`conversation-scroll${loading ? " is-loading" : ""}`} ref={layout.scroll}>
        <div className="conversation-content" ref={layout.content}>
          {children}
        </div>
      </div>
    </ConversationFindSlot.Provider>
  );
}

export function ConversationComposerArea({
  layout,
  sessionId,
  deviceId,
  hasMessages,
  busy,
  sessionDropTarget,
  wrapRef,
  children,
}: {
  layout: Scroll;
  sessionId?: string;
  deviceId?: string;
  hasMessages: boolean;
  busy: boolean;
  sessionDropTarget?: string;
  wrapRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const share = useConversationShareMode(sessionId, deviceId);
  return (
    <>
      <div className="composer-area" style={share ? { display: "none" } : undefined}>
        {hasMessages && !layout.atBottom && (
          <Button
            className={`conversation-bottom ${busy ? "working" : ""}`}
            title="滚动到最新消息"
            aria-label="滚动到最新消息"
            onClick={layout.bottom}
          >
            {busy && (
              <span className="scroll-working" aria-label="正在执行">
                <i />
                <i />
                <i />
              </span>
            )}
            <ArrowDown size={17} className="scroll-arrow" />
          </Button>
        )}
        <div className="composer-wrap" data-session-drop-target={sessionDropTarget} ref={wrapRef}>
          {children}
        </div>
      </div>
      {share && <ShareSelectionFooter />}
    </>
  );
}

export function ConversationComposerFrame({
  fileDrop,
  children,
}: {
  fileDrop: boolean;
  children: ReactNode;
}) {
  return (
    <div className="conversation-composer-frame">
      {children}
      {fileDrop && (
        <div className="conversation-file-drop-hint" role="status">
          <FilePlus2 size={16} aria-hidden="true" />
          <span>松开即可添加到当前会话</span>
        </div>
      )}
    </div>
  );
}
