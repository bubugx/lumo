import { t as translate } from "../lib/i18n";
import { LumoTasks } from "./LumoTasks";
import { useLumoWork } from "../lib/lumo-work";
import { watchLumoWork } from "../lib/lumo-work-host";
import { ConversationTask } from "./ConversationTask";
import { SessionDeliveries } from "./SessionDeliveries";
import { Subagents } from "./Subagents";
import { Button as UiButton } from "@lumo/ui";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { File, FilePlus2, Image, ListTree, Plus, Terminal } from "lucide-react";
import { useHub } from "../lib/store";
import { openArtifact } from "../lib/file-preview";
import { executionOverview } from "../lib/execution-overview";
import { openLiveTerminal, openSources, useTerminals, watchTerminals } from "../lib/tool-resources";
import { Menu } from "./Select";
import { executionStarted, sessionBusy } from "../lib/sessions";
import { executionFloatVisible, useExecutionFloat } from "../lib/execution-float-state";
import { useTaskSummaries } from "../lib/task-summaries";
import { useShallow } from "zustand/react/shallow";

export function useExecutionFloatVisibility() {
  const { activeSession, page, enabled, hasHistory } = useHub(
    useShallow((s) => {
      const session = s.sessions.find((item) => item.id === s.activeSession);
      return {
        activeSession: s.activeSession,
        page: s.page,
        enabled: s.activityFloatEnabled !== false,
        hasHistory:
          session?.kind === "lumo"
            ? session.messages.some(
                (message) => message.role === "user" || message.role === "assistant",
              )
            : executionStarted(session),
      };
    }),
  );
  const hasDraft = useTaskSummaries((s) => s.jobs.some((job) => job.sessionId === activeSession));
  return useExecutionFloat(
    (state) =>
      page === "workbench" && executionFloatVisible(state, enabled, hasHistory || hasDraft),
  );
}

const artifactKinds = {
  document: { label: ["文档", "document"], names: /document|文档/i },
  spreadsheet: { label: ["表格", "spreadsheet"], names: /spreadsheet|表格/i },
  presentation: { label: ["演示文稿", "presentation"], names: /presentation|slide|幻灯|演示/i },
  website: { label: ["网站", "website"], names: /website|网页|前端/i },
} as const;
const artifactKindIds = Object.keys(artifactKinds) as (keyof typeof artifactKinds)[];

function createArtifact(kindId: keyof typeof artifactKinds) {
  const hub = useHub.getState();
  const kind = artifactKinds[kindId];
  // Compose a task in the existing chat; preserve the user's draft and let them send it.
  const resource = hub.resources.find((r) => r.enabled && kind.names.test(r.name));
  const text = translate(
    "请{0}创建一个{1}，先和我确认具体内容与要求。",
    "Please {0}create a {1}. Confirm the content and requirements with me first.",
    resource ? translate("使用 @{0} ", "use @{0} to ", resource.name) : "",
    translate(kind.label[0], kind.label[1]),
  );
  window.dispatchEvent(
    new CustomEvent("lumo:compose", {
      detail: {
        text,
        mode: "append",
        sessionId: hub.activeSession,
        attachments: [],
        mentionIds: resource ? [`resource:${resource.id}`] : [],
      },
    }),
  );
}
export function ActivityFloat({ inert = false }: { inert?: boolean }) {
  const session = useHub((s) => s.sessions.find((t) => t.id === s.activeSession));
  const lumoWork = useLumoWork(session?.id || "");
  const concierge = session?.kind === "lumo" || lumoWork.length > 0;
  useEffect(
    () => (concierge && session ? watchLumoWork(session.id) : undefined),
    [concierge, session?.id],
  );
  const page = useHub((s) => s.page);
  const visible = useExecutionFloatVisibility();
  const terminals = useTerminals((s) => s.items);
  const terminalError = useTerminals((s) => s.error);
  const overview = useMemo(() => executionOverview(session), [session?.messages]);
  const outputFiles = session && sessionBusy(session) ? [] : overview.files;
  const ref = useRef<HTMLElement>(null);
  const reopenWidth = useRef<number>(undefined);
  useEffect(watchTerminals, []);
  useLayoutEffect(() => {
    const host = ref.current?.closest<HTMLElement>(".workbench");
    if (!host) return;
    let frame = 0;
    let previousWidth = host.getBoundingClientRect().width;
    const update = (width: number) => {
      // A hidden tab has no layout; it is not a compact conversation. Keep
      // its responsive state until there is a visible width to measure.
      if (width <= 0) return;
      const messageWidth =
        Number.parseFloat(getComputedStyle(host.querySelector(".messages") || host).maxWidth) ||
        850;
      const gutter = (width - messageWidth) / 2;
      const overviewWidth = Math.max(240, Math.min(292, width - 720));
      const compact = width < 840;
      const state = useExecutionFloat.getState();
      const enabled = useHub.getState().activityFloatEnabled !== false;
      if (!enabled) reopenWidth.current = undefined;
      if (compact && width < previousWidth - 1 && state.manualOpen) {
        reopenWidth.current = enabled ? previousWidth : undefined;
        state.reset();
      }
      previousWidth = width;
      useExecutionFloat.getState().setCompact(compact);
      if (enabled && reopenWidth.current != null && width >= reopenWidth.current - 1) {
        reopenWidth.current = undefined;
        if (compact) useExecutionFloat.setState({ manualOpen: true });
      }
      host.style.setProperty("--execution-float-width", `${overviewWidth}px`);
      document.documentElement.style.setProperty(
        "--tool-mirror-width",
        `${Math.max(200, Math.min(292, gutter - 32))}px`,
      );
    };
    // Recompute the float size before the returning tab paints.
    update(previousWidth);
    // Defer updates from observer delivery to the next frame in WebKit.
    const observer = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => update(entry.contentRect.width));
    });
    observer.observe(host);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      host.style.removeProperty("--execution-float-width");
    };
  }, [page]);
  useEffect(() => {
    reopenWidth.current = undefined;
    useExecutionFloat.getState().reset();
    return () => useExecutionFloat.getState().reset();
  }, [session?.id, page]);
  useEffect(() => {
    const element = ref.current;
    let frame = 0;
    const update = () =>
      document.documentElement.style.setProperty(
        "--execution-float-height",
        visible && element ? `${element.offsetHeight + 12}px` : "0px",
      );
    update();
    if (!element) return;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.documentElement.style.setProperty("--execution-float-height", "0px");
    };
  }, [visible]);
  const processes = terminals.filter((t) => t.running && t.sessionId === session?.id);
  return (
    <aside
      ref={ref}
      className="execution-float"
      hidden={!visible}
      inert={inert}
      aria-label={translate("会话执行概览", "Overview of session execution")}
    >
      {concierge && session ? (
        <LumoTasks sessionId={session.id} variant="panel" />
      ) : (
        <>
          {session && !session.archivedAt && (
            <section aria-label={translate("关联任务", "Associated Tasks")}>
              <header>
                <span>{translate("关联任务", "Associated Tasks")}</span>
              </header>
              <ConversationTask session={session} />
            </section>
          )}
          <section>
            <header>
              <span>{translate("输出内容", "Output Contents")}</span>
              {visible && (
                <Menu
                  label={translate("创建文件或站点", "Create file or site")}
                  trigger={
                    <UiButton
                      className="icon-button"
                      aria-label={translate("创建文件或站点", "Create file or site")}
                    >
                      <Plus size={15} />
                    </UiButton>
                  }
                  items={artifactKindIds.map((kindId) => {
                    const [chinese, english] = artifactKinds[kindId].label;
                    return {
                      label: translate("创建{0}", "Create {0}", translate(chinese, english)),
                      onSelect: () => createArtifact(kindId),
                    };
                  })}
                />
              )}
            </header>
            {outputFiles.length ? (
              outputFiles.slice(-3).map((file) => (
                <UiButton
                  className="execution-resource"
                  key={file.path}
                  onClick={() => openArtifact(file.path, true)}
                  title={file.path}
                >
                  <File size={14} />
                  <span>{file.path.split(/[\\/]/).pop()}</span>
                  {file.additions != null && (
                    <small className="lines-added">+{file.additions}</small>
                  )}
                  {file.deletions != null && (
                    <small className="lines-removed">−{file.deletions}</small>
                  )}
                </UiButton>
              ))
            ) : (
              <UiButton
                className="execution-empty-action"
                onClick={() => createArtifact("document")}
              >
                <FilePlus2 size={14} />
                {translate("创建文件或站点", "Create file or site")}
              </UiButton>
            )}
            {outputFiles.length > 3 && (
              <UiButton
                className="execution-see-all"
                onClick={() => openArtifact(outputFiles.at(-1)!.path, true)}
              >
                {translate("查看全部 ", "Show All ")}
                {outputFiles.length}
                {translate(" 个变更", " Change")}
              </UiButton>
            )}
          </section>
          <SessionDeliveries session={page === "workbench" ? session : undefined} />
          {visible && <Subagents key={session?.id} session={session} />}
        </>
      )}
      <section>
        <header>
          <span>{translate("后台进程", "Backstage process")}</span>
          {!!processes.length && <small>{processes.length}</small>}
        </header>
        {processes.slice(0, 2).map((process) => (
          <UiButton
            className="execution-resource"
            key={process.id}
            onClick={() => openLiveTerminal(process)}
            title={process.title}
          >
            <Terminal size={14} />
            <span>{process.title}</span>
            <i className="process-running" aria-label={translate("运行中", "Running")} />
          </UiButton>
        ))}
        {!processes.length && (
          <p className="execution-empty">
            {terminalError
              ? translate("无法读取本机进程", "Could not initialise Bonobo")
              : translate("暂无后台进程", "No backstage process for the moment")}
          </p>
        )}
      </section>
      <section>
        <header>
          <span>{translate("来源", "Activity Float")}</span>
          <UiButton
            className="icon-button"
            aria-label={translate("添加来源", "Add Source")}
            onClick={() => window.dispatchEvent(new Event("lumo:add-source"))}
          >
            <Plus size={15} />
          </UiButton>
        </header>
        {overview.sources.slice(0, 2).map((source) => (
          <UiButton
            className="execution-resource"
            key={source.id}
            onClick={() => openSources(session!.id, source.id)}
            title={source.name}
          >
            {source.preview ? (
              <img src={source.preview} alt="" />
            ) : source.mime.startsWith("image/") ? (
              <Image size={14} />
            ) : (
              <File size={14} />
            )}
            <span>{source.name}</span>
          </UiButton>
        ))}
        {!overview.sources.length && (
          <p className="execution-empty">
            {translate("本会话发送的图片和文件", "Pictures and files sent by this session")}
          </p>
        )}
        {!!overview.sources.length && (
          <UiButton className="execution-see-all" onClick={() => openSources(session!.id)}>
            <ListTree size={13} />
            {translate("查看全部", "View All ")}
            {overview.sources.length > 2
              ? translate(" {0} 项", " {0} item", overview.sources.length)
              : ""}
          </UiButton>
        )}
      </section>
    </aside>
  );
}
export function ChangesSummary({ sessionId }: { sessionId?: string }) {
  const session = useHub((s) => s.sessions.find((t) => t.id === sessionId));
  const messages = session?.messages;
  const overview = useMemo(
    () => executionOverview(messages ? { messages } : undefined),
    [messages],
  );
  const outputFiles = overview.files;
  if (!session || sessionBusy(session) || !outputFiles.length) return null;
  return (
    <UiButton
      className="composer-changes-summary"
      onClick={() => openArtifact(outputFiles.at(-1)!.path, true, session.id)}
      aria-label={translate(
        "查看 {0} 个文件的变更",
        "Viewing {0} file changes",
        outputFiles.length,
      )}
    >
      <File size={13} />
      <span>
        {outputFiles.length}
        {translate(" 个文件已更改", " File Changed")}
      </span>
      {overview.hasLineCounts && (
        <>
          <b className="lines-added">+{overview.additions}</b>
          <b className="lines-removed">−{overview.deletions}</b>
        </>
      )}
    </UiButton>
  );
}
