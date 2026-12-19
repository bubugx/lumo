import * as Primitive from "@radix-ui/react-tooltip";
import { useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Button } from "./index";

type Side = Primitive.TooltipContentProps["side"];

export function Tooltip({
  label,
  children,
  side = "bottom",
  openOnClick = false,
}: {
  label: ReactNode;
  children: ReactElement;
  side?: Side;
  openOnClick?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const pinned = useRef(false);
  const leavingPinnedTrigger = useRef(false);
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  const changeOpen = (next: boolean) => {
    if (next) setContainer(trigger.current?.closest("dialog") || undefined);
    else pinned.current = false;
    setOpen(next);
  };
  return (
    <Primitive.Provider delayDuration={350} disableHoverableContent>
      <Primitive.Root
        open={open}
        onOpenChange={(next) => {
          if (!next && leavingPinnedTrigger.current) return;
          changeOpen(next);
        }}
      >
        <Primitive.Trigger
          ref={trigger}
          asChild
          aria-expanded={openOnClick ? open : undefined}
          onPointerDown={
            openOnClick
              ? (event) => {
                  // Radix normally dismisses tooltips on pointer down and click.
                  event.preventDefault();
                }
              : undefined
          }
          onPointerLeave={
            openOnClick
              ? () => {
                  // Let Radix reset its hover tracking while keeping a clicked hint open.
                  leavingPinnedTrigger.current = pinned.current;
                  queueMicrotask(() => {
                    leavingPinnedTrigger.current = false;
                  });
                }
              : undefined
          }
          onClick={
            openOnClick
              ? (event) => {
                  event.preventDefault();
                  trigger.current?.focus({ preventScroll: true });
                  pinned.current = !pinned.current;
                  changeOpen(pinned.current);
                }
              : undefined
          }
        >
          {children}
        </Primitive.Trigger>
        <Primitive.Portal container={container}>
          <Primitive.Content
            className="lumo-tooltip tool-tooltip"
            side={side}
            sideOffset={6}
            collisionPadding={8}
            onPointerDownOutside={(event) => {
              if (openOnClick && trigger.current?.contains(event.target as Node))
                event.preventDefault();
            }}
          >
            {label}
            <Primitive.Arrow asChild width={12} height={6}>
              <svg className="lumo-tooltip-arrow" viewBox="0 0 12 6" aria-hidden="true">
                <path d="M0 0 6 6 12 0" />
              </svg>
            </Primitive.Arrow>
          </Primitive.Content>
        </Primitive.Portal>
      </Primitive.Root>
    </Primitive.Provider>
  );
}

export function ToolIconButton({
  tooltip,
  tooltipContent,
  tooltipSide,
  tooltipOpenOnClick,
  disabled,
  loading,
  ...props
}: Omit<ComponentProps<typeof Button>, "title"> & {
  tooltip: string;
  tooltipContent?: ReactNode;
  tooltipSide?: Side;
  tooltipOpenOnClick?: boolean;
}) {
  const button = (
    <Button type="button" aria-label={tooltip} disabled={disabled} loading={loading} {...props} />
  );
  return (
    <Tooltip label={tooltipContent ?? tooltip} side={tooltipSide} openOnClick={tooltipOpenOnClick}>
      {disabled || loading ? (
        <span className="lumo-tooltip-disabled tool-tooltip-disabled">{button}</span>
      ) : (
        button
      )}
    </Tooltip>
  );
}
