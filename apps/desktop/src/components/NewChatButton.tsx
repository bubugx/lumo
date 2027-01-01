import * as Context from "@radix-ui/react-context-menu";
import { Button } from "@lumo/ui";
import { SquarePen } from "lucide-react";
import { useRef } from "react";
import { t } from "../lib/i18n";
import { useOverlayScope } from "../lib/overlay-scope";

export function NewChatButton({
  sidebar,
  onClick,
  roleOptions,
}: {
  sidebar?: boolean;
  onClick: () => void;
  roleOptions?: { label: string; onSelect: () => void }[];
}) {
  const scope = useOverlayScope();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<(() => void) | null>(null);
  const label = sidebar ? t("新聊天", "New chat") : t("新建会话", "New chat");
  const button = (
    <Button
      ref={trigger}
      className={sidebar ? "sidebar-action" : "icon-button"}
      title={sidebar ? undefined : label}
      aria-label={label}
      aria-keyshortcuts={roleOptions ? "Shift+F10 ContextMenu" : undefined}
      onClick={onClick}
    >
      {sidebar ? (
        <>
          <span className="sidebar-action-icon" aria-hidden="true">
            <SquarePen size={16} />
          </span>
          <span className="sidebar-action-label">{label}</span>
        </>
      ) : (
        <SquarePen size={17} aria-hidden="true" />
      )}
    </Button>
  );
  if (!roleOptions) return button;
  return (
    <Context.Root key={scope}>
      <Context.Trigger
        asChild
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const { left, top, height } = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: left + 8,
              clientY: top + height / 2,
            }),
          );
        }}
      >
        {button}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content
          className="menu-content"
          aria-label={t("新建会话选项", "New chat options")}
          onCloseAutoFocus={(event) => {
            if (event.defaultPrevented) return;
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
            const action = pending.current;
            pending.current = null;
            if (action) setTimeout(action, 0);
          }}
        >
          {roleOptions.map(({ label, onSelect }) => (
            <Context.Item
              key={label}
              className="menu-item"
              onSelect={() => {
                pending.current = onSelect;
              }}
            >
              {label}
            </Context.Item>
          ))}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
