import { t as translate } from "../lib/i18n";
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
      <h1>
        {lumo
          ? translate("交给 Lumo 来安排", "Let Lumo take it from here")
          : mode === "team"
            ? translate("让角色协作完成任务", "Work with your team")
            : translate("想做些什么？", "What would you like to do?")}
      </h1>
      {lumo && (
        <p className="lumo-welcome-description">
          {translate(
            "告诉我你的目标。我会选择项目、安排任务，跟进执行并汇总结果。",
            "Tell me your goal. I’ll choose a project, coordinate the work, and summarize the results.",
          )}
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
      label={translate("会话模式", "Session mode")}
      value={mode}
      disabled={disabled}
      options={[
        { value: "single", label: translate("普通对话", "Standard chat") },
        {
          value: "team",
          label: translate("角色协作", "Role collaboration"),
          disabled: teamDisabled,
        },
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
            title={translate("滚动到最新消息", "Scroll to the latest message")}
            aria-label={translate("滚动到最新消息", "Scroll to the latest message")}
            onClick={layout.bottom}
          >
            {busy && (
              <span className="scroll-working" aria-label={translate("正在执行", "Running")}>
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
          <span>{translate("松开即可添加到当前会话", "Drop to add to this session")}</span>
        </div>
      )}
    </div>
  );
}
