import * as Dialog from "@radix-ui/react-dialog";
import { Button, Input } from "@lumo/ui";
import { Check, FolderGit2, GitBranch, GitFork, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { errorText } from "../lib/bridge";
import {
  workbenchGit,
  type GitCheckout,
  type GitRepository,
  type GitWorktree,
} from "../lib/file-workbench-git";
import { t } from "../lib/i18n";

type PickerKind = "branch" | "worktree";
type Option = { value: string; label: string; detail?: string; current: boolean };

export function FileGitStatus({
  project,
  cwd,
  sessionId,
  checkout,
  branch,
  busy,
  anchor,
  onWorktree,
  onBranch,
}: {
  project: string;
  cwd: string;
  sessionId?: string;
  checkout?: GitCheckout | null;
  branch?: string;
  busy: boolean;
  anchor: RefObject<HTMLDivElement | null>;
  onWorktree: (path: string, label: string) => void;
  onBranch: () => void;
}) {
  const [picker, setPicker] = useState<PickerKind>();
  const trigger = useRef<HTMLButtonElement>(null);
  if (!project && !checkout && !branch) return null;
  return (
    <footer
      className="workspace-git-status"
      aria-label={t("文件查看器状态栏", "File viewer status bar")}
    >
      {project && (
        <span title={project}>
          <FolderGit2 size={13} />
          <span>{project}</span>
        </span>
      )}
      {checkout ? (
        <>
          <Button
            aria-label={t("切换分支：{0}", "Switch branch: {0}", branch || checkout.branch)}
            aria-haspopup="dialog"
            title={branch || checkout.branch}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              setPicker("branch");
            }}
          >
            <GitBranch size={13} />
            <span>{branch || checkout.branch}</span>
          </Button>
          {checkout.hasOtherWorktrees && (
            <Button
              aria-label={t(
                "切换工作树：{0}",
                "Switch worktree: {0}",
                checkout.worktree ?? checkout.name,
              )}
              aria-haspopup="dialog"
              title={checkout.root}
              onClick={(event) => {
                trigger.current = event.currentTarget;
                setPicker("worktree");
              }}
            >
              <GitFork size={13} />
              <span>{checkout.worktree ?? t("主工作树", "Main worktree")}</span>
            </Button>
          )}
        </>
      ) : branch ? (
        <span title={branch}>
          <GitBranch size={13} />
          <span>{branch}</span>
        </span>
      ) : null}
      {picker && checkout && (
        <GitPicker
          key={picker}
          kind={picker}
          cwd={cwd}
          sessionId={sessionId}
          checkout={checkout}
          busy={busy}
          anchor={anchor}
          onWorktree={onWorktree}
          onBranch={onBranch}
          onDismiss={() => setPicker(undefined)}
          returnFocus={() => trigger.current?.focus({ preventScroll: true })}
        />
      )}
    </footer>
  );
}

function GitPicker({
  kind,
  cwd,
  sessionId,
  checkout,
  busy,
  anchor,
  onWorktree,
  onBranch,
  onDismiss,
  returnFocus,
}: {
  kind: PickerKind;
  cwd: string;
  sessionId?: string;
  checkout: GitCheckout;
  busy: boolean;
  anchor: RefObject<HTMLDivElement | null>;
  onWorktree: (path: string, label: string) => void;
  onBranch: () => void;
  onDismiss: () => void;
  returnFocus: () => void;
}) {
  const branchPicker = kind === "branch";
  const label = branchPicker ? t("切换分支", "Switch branch") : t("切换工作树", "Switch worktree");
  const placeholder = branchPicker
    ? t("搜索本地分支…", "Search local branches…")
    : t("搜索工作树…", "Search worktrees…");
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [options, setOptions] = useState<Option[]>();
  const [snapshot, setSnapshot] = useState<GitRepository>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const writing = useRef(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0 });
  const repositoryId = checkout.id;
  useLayoutEffect(() => {
    const area = anchor.current;
    if (!area) return;
    const viewer = area.querySelector(".workspace-viewer") || area;
    const measure = () => {
      const center = viewer.getBoundingClientRect();
      const width = Math.min(510, Math.max(0, center.width - 16));
      setPosition({ left: center.left + (center.width - width) / 2, top: center.top + 8, width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewer);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [anchor]);
  useEffect(() => {
    let active = true;
    setError("");
    setOptions(undefined);
    const args = { repositoryId };
    const read = branchPicker
      ? Promise.all([
          workbenchGit<GitRepository | null>(cwd, "status"),
          workbenchGit<string[]>(cwd, "branches", args),
        ]).then(([repo, branches]) => {
          if (!repo || repo.id !== repositoryId)
            throw new Error(
              t("Git 仓库已切换，请重新打开", "The repository changed. Reopen the picker."),
            );
          if (active) setSnapshot(repo);
          return branches.map((value) => ({ value, label: value, current: value === repo.branch }));
        })
      : workbenchGit<GitWorktree[]>(cwd, "worktrees", args).then((trees) =>
          trees.map((tree) => ({
            value: tree.path,
            label: tree.name,
            detail: [tree.branch || tree.head?.slice(0, 8), tree.path].filter(Boolean).join(" · "),
            current: tree.current,
          })),
        );
    void read
      .then((result) => {
        if (active) setOptions(result.sort((a, b) => Number(b.current) - Number(a.current)));
      })
      .catch((reason) => {
        if (active) setError(errorText(reason));
      });
    return () => {
      active = false;
    };
  }, [attempt, branchPicker, cwd, repositoryId]);
  const term = query.trim().toLocaleLowerCase();
  const matches = options?.filter(({ label, detail }) =>
    `${label} ${detail ?? ""}`.toLocaleLowerCase().includes(term),
  );
  const selected = matches?.length ? Math.min(index, matches.length - 1) : 0;

  async function choose(option?: Option) {
    if (!option || writing.current) return;
    if (option.current) return onDismiss();
    if (!branchPicker) {
      onDismiss();
      onWorktree(option.value, option.label);
      return;
    }
    if (busy || !snapshot) return;
    writing.current = true;
    setPending(true);
    setError("");
    try {
      await workbenchGit(
        cwd,
        "write",
        {
          repositoryId,
          operation: "switch",
          branch: option.value,
          commandId: crypto.randomUUID(),
          expectedBranch: snapshot.branch,
          expectedHead: snapshot.head,
          expectedVersion: snapshot.version,
        },
        sessionId,
      );
      onBranch();
      onDismiss();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      writing.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !writing.current) onDismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="workspace-git-picker-overlay" />
        <Dialog.Content
          className="workspace-git-picker"
          aria-describedby={undefined}
          style={position}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus();
          }}
          onEscapeKeyDown={(event) => {
            if (writing.current) event.preventDefault();
          }}
        >
          <Dialog.Title>{label}</Dialog.Title>
          <div className="workspace-git-picker-input">
            <Search size={15} />
            <Input
              ref={input}
              role="combobox"
              aria-label={placeholder}
              aria-autocomplete="list"
              aria-expanded={true}
              aria-controls={listId}
              aria-activedescendant={matches?.length ? `${listId}-${selected}` : undefined}
              value={query}
              placeholder={placeholder}
              readOnly={pending}
              onChange={(event) => {
                setQuery(event.target.value);
                setIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !matches?.length || pending) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void choose(matches[selected]);
                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next =
                    (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) %
                    matches.length;
                  setIndex(next);
                  document
                    .getElementById(`${listId}-${next}`)
                    ?.scrollIntoView({ block: "nearest" });
                }
              }}
            />
          </div>
          {error && (
            <div className="workspace-git-picker-feedback" role="alert">
              <span>{error}</span>
              <Button onClick={() => setAttempt(attempt + 1)}>
                {t("刷新列表", "Reload list")}
              </Button>
            </div>
          )}
          {branchPicker && busy && (
            <div className="workspace-git-picker-feedback" role="status">
              {t(
                "请在任务完成并保存文件后切换分支。",
                "Finish the task and save files before switching branches.",
              )}
            </div>
          )}
          <div
            id={listId}
            className="workspace-git-picker-options"
            role="listbox"
            aria-label={label}
            aria-busy={pending || (!options && !error)}
          >
            {matches?.map((item, i) => (
              <Button
                key={item.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === selected}
                tabIndex={-1}
                disabled={pending || (branchPicker && busy && !item.current)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void choose(item)}
              >
                <span>
                  {item.label}
                  {item.detail && <small title={item.detail}>{item.detail}</small>}
                </span>
                {item.current && <Check size={14} aria-label={t("当前", "Current")} />}
              </Button>
            ))}
            {!error && !matches?.length && (
              <p className="workspace-list-empty" role="status">
                {options ? t("没有匹配结果", "No matches") : t("正在读取 Git…", "Reading Git…")}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
