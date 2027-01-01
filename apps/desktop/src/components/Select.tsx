import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { ToolIconButton } from "./Tooltip";
import { useOverlayScope } from "../lib/overlay-scope";
import { Children, isValidElement, useRef, type ReactNode, type ReactElement } from "react";
export type { SelectOption } from "@lumo/ui/select";
import { Select as SharedSelect, type SelectOption, type SelectProps } from "@lumo/ui/select";
export function Select(props: SelectProps) {
  const scope = useOverlayScope();
  return <SharedSelect {...props} scopeKey={scope} />;
}
export function SelectField({
  value,
  onChange,
  children,
  "aria-label": label,
}: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  "aria-label"?: string;
}) {
  const options: SelectOption[] = [];
  const flatten = (nodes: ReactNode) =>
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      const p = (
        node as ReactElement<{
          value?: string;
          children?: ReactNode;
          disabled?: boolean;
        }>
      ).props;
      if (node.type === "option")
        options.push({
          value: String(p.value ?? ""),
          label: Children.toArray(p.children).join(""),
          disabled: p.disabled,
        });
      else if (p.children) flatten(p.children);
    });
  flatten(children);
  return (
    <Select
      value={value}
      label={label || translate("选择配置", "Select Configuration")}
      onValueChange={(v) => onChange({ target: { value: v } })}
      options={options}
    />
  );
}
export function Menu({
  label = translate("更多操作", "More actions"),
  trigger,
  items,
  contentClassName = "",
}: {
  label?: string;
  trigger?: ReactNode;
  contentClassName?: string;
  items: {
    label: string;
    onSelect: () => void;
    danger?: boolean;
    disabled?: boolean;
  }[];
}) {
  const pending = useRef<(() => void) | null>(null);
  const interaction = useRef<"pointer" | "keyboard">("pointer");
  const scope = useOverlayScope();
  return (
    <Dropdown.Root key={scope}>
      <Dropdown.Trigger
        asChild
        onPointerDownCapture={() => (interaction.current = "pointer")}
        onKeyDownCapture={() => (interaction.current = "keyboard")}
      >
        {isValidElement(trigger) && (trigger.type === "button" || trigger.type === UiButton) ? (
          trigger
        ) : (
          <ToolIconButton className="icon-button" tooltip={label} tooltipSide="top">
            {trigger || <MoreHorizontal size={17} />}
          </ToolIconButton>
        )}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className={`menu-content ${contentClassName}`}
          align="end"
          sideOffset={5}
          onPointerDownCapture={() => (interaction.current = "pointer")}
          onKeyDownCapture={() => (interaction.current = "keyboard")}
          onPointerDownOutside={() => (interaction.current = "pointer")}
          onCloseAutoFocus={(event) => {
            if (!pending.current) {
              // Pointer dismissal must not refocus the trigger and reopen its tooltip.
              if (interaction.current === "pointer") event.preventDefault();
              return;
            }
            event.preventDefault();
            const action = pending.current;
            pending.current = null;
            // Open the next popover after the menu releases its focus scope.
            setTimeout(action, 0);
          }}
        >
          {items.map((x, i) => (
            <Dropdown.Item
              className={`menu-item ${x.danger ? "danger" : ""}`}
              key={i}
              onSelect={() => {
                pending.current = x.onSelect;
              }}
              disabled={x.disabled}
            >
              {x.label}
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
