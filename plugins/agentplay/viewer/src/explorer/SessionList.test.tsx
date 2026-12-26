import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionExplorerSessionSchema } from "@/core/schema";
import { installViewerLocale } from "@/locales/presentation";
import { SessionList } from "./SessionList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = (seqs: number[]) =>
  sessionExplorerSessionSchema.parse({
    sessionId: "s1",
    startedAt: "2026-01-02T03:04:05Z",
    search: { count: seqs.length, seqs, chips: [] },
  });

let host: HTMLElement | null = null;
afterEach(() => {
  const current = host as (HTMLElement & { _root?: ReturnType<typeof createRoot> }) | null;
  act(() => current?._root?.unmount());
  host?.remove();
  host = null;
});

function render(seqs: number[]) {
  host ??= document.body.appendChild(document.createElement("div"));
  const root = host as HTMLElement & { _root?: ReturnType<typeof createRoot> };
  root._root ??= createRoot(host);
  act(() =>
    root._root!.render(
      <SessionList
        sessions={[session(seqs)]}
        selectedId="s1"
        onSelect={() => {}}
        onOpen={() => {}}
        search="x"
        onSearch={() => {}}
        hasMore={false}
        loadingMore={false}
        onLoadMore={() => {}}
        onJump={() => {}}
      />,
    ),
  );
  return host;
}

describe("SearchMatches stepper", () => {
  it("restarts at the first match when the match list changes", () => {
    const el = render([1, 2, 3, 4, 5]);
    const next = () => el.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!;
    for (let k = 0; k < 4; k++) act(() => next().click());
    expect(el.textContent).toContain("Match 5 of 5");
    render([7, 8]);
    expect(el.textContent).toContain("Match 1 of 2");
  });
});

describe("compact session navigation", () => {
  it("keeps metadata out of the list and separates selection from opening details", () => {
    host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    (host as HTMLElement & { _root?: ReturnType<typeof createRoot> })._root = root;
    const onSelect = vi.fn(),
      onOpen = vi.fn();
    const row = sessionExplorerSessionSchema.parse({
      sessionId: "s2",
      sessionTitle: "明确的任务标题",
      startedAt: "2026-01-02T03:04:05Z",
      agentTool: "codex",
      repos: ["internal-repo-id"],
      calls: 639,
      costUsd: 42,
      userTurns: 6,
      errors: 8,
      compactions: 2,
    });
    act(() =>
      root.render(
        <SessionList
          sessions={[row]}
          selectedId="s2"
          onSelect={onSelect}
          onOpen={onOpen}
          search=""
          onSearch={() => {}}
          hasMore={false}
          loadingMore={false}
          onLoadMore={() => {}}
        />,
      ),
    );
    expect(host.textContent).toContain("明确的任务标题");
    expect(host.textContent).toContain("Codex");
    expect(host.textContent).not.toContain("internal-repo-id");
    expect(host.textContent).not.toContain("639");
    expect(host.textContent).not.toContain("42");
    expect(host.querySelector('[aria-label="8 execution errors"]')).not.toBeNull();
    const stopLocale = installViewerLocale(host);
    expect(host.querySelector(".agentplay-session-errors")?.getAttribute("aria-label")).toBe(
      "8 个执行错误",
    );
    stopLocale();
    act(() => host!.querySelector<HTMLButtonElement>(".agentplay-session-select")!.click());
    expect(onSelect).toHaveBeenCalledWith("s2");
    expect(onOpen).not.toHaveBeenCalled();
    act(() => host!.querySelector<HTMLButtonElement>(".agentplay-session-open")!.click());
    expect(onOpen).toHaveBeenCalledWith("s2");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
