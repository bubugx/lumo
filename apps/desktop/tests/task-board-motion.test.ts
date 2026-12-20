// @vitest-environment jsdom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useTaskBoardMotion } from "../src/lib/task-board-motion";

type Card = { id: string; x: number; state?: string };

const animateCard = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
const animateBadge = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
const existing = { id: "existing", x: 40, state: "queued" };
let root: ReturnType<typeof createRoot>;

function Board({ x, y, width, cards }: { x: number; y: number; width: number; cards: Card[] }) {
  const board = useRef<HTMLDivElement>(null);
  useTaskBoardMotion(board, "all tasks", false);
  return createElement(
    "div",
    {
      ref: (node: HTMLDivElement | null) => {
        board.current = node;
        if (node) node.getBoundingClientRect = () => new DOMRect(x, y, width, 450);
      },
    },
    cards.map((card) =>
      createElement(
        "article",
        {
          key: card.id,
          "data-inbox-card": card.id,
          "data-execution-state": card.state,
          ref: (node: HTMLElement | null) => {
            if (!node) return;
            node.getBoundingClientRect = () => new DOMRect(x + card.x, y + 24, 150, 100);
            node.animate = animateCard;
          },
        },
        createElement("span", {
          className: "inbox-status-badge",
          ref: (node: HTMLSpanElement | null) => {
            if (node) node.animate = animateBadge;
          },
        }),
      ),
    ),
  );
}

const renderBoard = (x: number, y: number, cards: Card[], width = 700) =>
  act(() => root.render(createElement(Board, { x, y, width, cards })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("keeps existing cards still relative to the board when refreshed during a page transition", () => {
  renderBoard(230, 18, [existing]);
  renderBoard(140, 7, [{ ...existing }, { id: "new", x: 200 }]);
  renderBoard(16, 0, [{ ...existing }, { id: "new", x: 200 }]);

  expect(animateCard).not.toHaveBeenCalled();
  expect(animateBadge).not.toHaveBeenCalled();
});

test("lets cards follow their columns when a wider board redistributes the layout", () => {
  renderBoard(16, 0, [existing]);
  renderBoard(16, 0, [{ ...existing, x: 70 }], 800);

  expect(animateCard).not.toHaveBeenCalled();

  renderBoard(16, 0, [{ ...existing, x: 200 }], 800);

  expect(animateCard).toHaveBeenCalledExactlyOnceWith(
    [{ transform: "translate(-130px, 0px)" }, { transform: "translate(0, 0)" }],
    expect.anything(),
  );
});

test("animates a genuine card move by its distance within the moving board", () => {
  renderBoard(230, 18, [existing]);
  renderBoard(140, 7, [{ ...existing, x: 200 }]);

  expect(animateCard).toHaveBeenCalledExactlyOnceWith(
    [{ transform: "translate(-160px, 0px)" }, { transform: "translate(0, 0)" }],
    expect.anything(),
  );
});

test("keeps status feedback when the board itself is moving", () => {
  renderBoard(230, 18, [existing]);
  renderBoard(140, 7, [{ ...existing, state: "running" }]);

  expect(animateCard).not.toHaveBeenCalled();
  expect(animateBadge).toHaveBeenCalledExactlyOnceWith(
    [{ opacity: 0.45 }, { opacity: 1 }],
    expect.anything(),
  );
});
