import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import { Empty, LoadingOverlay } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { gt, valid } from "semver";
import {
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  Loader2,
  CheckCircle2,
  X,
} from "lucide-react";
import { call, errorText, uid } from "../lib/bridge";
import { InstallationProgress } from "./InstallationProgress";
import { useHub } from "../lib/store";
import type { Plugin } from "../lib/types";
import { preservePluginSettings } from "../lib/plugin-settings";
import {
  permissionNames,
  pluginCompatibilityIssue,
  skydivePermissionNotice,
} from "../lib/plugin-permissions";
import { serviceAddress } from "../lib/service";
type Release = {
  iconData?: string;
  id: string;
  packageName: string;
  version: string;
  official: boolean;
  manifest: Plugin["manifest"];
  author: string;
  notes: string;
};
export function Marketplace({ onInstalled }: { onInstalled?: (id: string) => void } = {}) {
  const s = useHub();
  const server = serviceAddress();
  const [releases, setReleases] = useState<Release[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("refresh");
  const [taskId, setTaskId] = useState("");
  const [dialogOpen, setDialogOpenState] = useState(false);
  const dialogOpenRef = useRef(false);
  const setDialogOpen = useCallback((open: boolean) => {
    dialogOpenRef.current = open;
    setDialogOpenState(open);
  }, []);
  const [installStatus, setInstallStatus] = useState<"review" | "running" | "succeeded" | "failed">(
    "review",
  );
  const [installError, setInstallError] = useState("");
  const [previousVersion, setPreviousVersion] = useState<string>();
  const installing = useRef(false);
  const mounted = useRef(true);
  const fetching = useRef(false);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const [review, setReview] = useState<Release>();
  useEffect(() => {
    setDialogOpen(false);
  }, [s.page, setDialogOpen]);
  const refresh = async () => {
    if (fetching.current) return;
    fetching.current = true;
    setBusy("refresh");
    setError("");
    try {
      const value = await call<{ plugins: Release[] }>("marketplace_catalog", {
        server,
      });
      if (mounted.current) setReleases(value.plugins);
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      fetching.current = false;
      if (mounted.current) setBusy("");
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [server]);
  const install = async (release: Release) => {
    if (installing.current) return;
    installing.current = true;
    const taskId = uid();
    setTaskId(taskId);
    setBusy(release.id);
    setInstallError("");
    setInstallStatus("running");
    try {
      const plugin = await call<Plugin>("marketplace_install", {
        server,
        id: release.id,
        taskId,
        expectedVersion: release.version,
        expectedManifest: release.manifest,
      });
      const previous = useHub.getState().plugins.find((p) => p.id === plugin.id);
      if (previous)
        plugin.enabled =
          previous.enabled &&
          plugin.manifest.permissions.every((permission) =>
            previous.manifest.permissions.includes(permission),
          );
      s.update({
        plugins: [
          ...useHub.getState().plugins.filter((p) => p.id !== plugin.id),
          preservePluginSettings(previous, plugin),
        ],
      });
      await useHub.getState().save();
      if (mounted.current) {
        setInstallStatus("succeeded");
        if (dialogOpenRef.current) return;
      }
      s.notify(
        previous
          ? previous.enabled && !plugin.enabled
            ? "插件已更新，新增权限需确认后启用。"
            : "插件已更新，已保留启用状态。"
          : "插件已安装，请检查权限后启用。",
      );
    } catch (e) {
      if (mounted.current) {
        setInstallError(errorText(e));
        setInstallStatus("failed");
      }
    } finally {
      installing.current = false;
      if (mounted.current) setBusy("");
    }
  };
  return (
    <section className="marketplace" aria-label="插件市场">
      <div className="marketplace-address">
        <Store size={16} />
        <span>插件市场</span>
        <UiButton
          className="secondary"
          disabled={!!busy}
          loading={busy === "refresh"}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
          检查更新
        </UiButton>
      </div>
      <label className="marketplace-search">
        <Search size={15} />
        <UiInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索插件"
          aria-label="搜索插件"
        />
      </label>
      <div className="marketplace-results" aria-busy={busy === "refresh"} aria-label="插件列表">
        <div inert={busy === "refresh"}>
          {!releases && !!error && (
            <div className="marketplace-intro">
              <strong>插件列表加载失败</strong>
              <UiButton className="secondary" onClick={() => void refresh()}>
                重试
              </UiButton>
            </div>
          )}
          {releases && (
            <div className="marketplace-grid">
              {releases
                .filter((p) =>
                  `${p.manifest.name} ${p.manifest.description}`
                    .toLowerCase()
                    .includes(query.toLowerCase()),
                )
                .map((p) => {
                  const compatibilityIssue = pluginCompatibilityIssue(p.manifest);
                  const installed = s.plugins.find((x) => x.id === p.id);
                  const update =
                    installed &&
                    valid(installed.manifest.version) &&
                    valid(p.version) &&
                    gt(p.version, installed.manifest.version);
                  return (
                    <article key={p.id}>
                      <span className="marketplace-icon">
                        <CatalogPluginIcon plugin={p} size={30} />
                      </span>
                      <div>
                        <strong>
                          {p.manifest.name}
                          {p.official && (
                            <small>
                              <ShieldCheck size={12} />
                              官方
                            </small>
                          )}
                        </strong>
                        <p>{p.manifest.description}</p>
                        {compatibilityIssue && <p>{compatibilityIssue}</p>}
                        <small>
                          {p.author} · v{p.version}
                        </small>
                      </div>
                      <UiButton
                        className="secondary"
                        disabled={
                          !!compatibilityIssue ||
                          (!!busy && busy !== p.id) ||
                          (busy !== p.id && !!installed && !update)
                        }
                        onClick={(event) => {
                          dialogTrigger.current = event.currentTarget;
                          if (busy !== p.id) {
                            setReview(p);
                            setPreviousVersion(installed?.manifest.version);
                            setTaskId("");
                            setInstallError("");
                            setInstallStatus("review");
                          }
                          setDialogOpen(true);
                        }}
                      >
                        {busy === p.id ? (
                          <Loader2 size={14} className="spin" aria-hidden="true" />
                        ) : (
                          <Download size={14} />
                        )}
                        {compatibilityIssue
                          ? "需更新客户端"
                          : busy === p.id
                            ? "查看进度"
                            : installed
                              ? update
                                ? "更新"
                                : "已安装"
                              : "安装"}
                      </UiButton>
                    </article>
                  );
                })}
            </div>
          )}
          {releases?.length === 0 && (
            <Empty title="暂无公开插件" description="发布并通过审核后会显示在这里。" />
          )}
        </div>
        {busy === "refresh" && (
          <LoadingOverlay
            className="marketplace-loading"
            indicator={<Loader2 size={20} className="spin" aria-hidden="true" />}
          >
            正在加载插件…
          </LoadingOverlay>
        )}
      </div>
      <Dialog.Root open={dialogOpen && !!review} onOpenChange={setDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="modal-shade" />
          {review && (
            <Dialog.Content
              className="modal plugin-install-dialog"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                dialogTrigger.current?.focus();
              }}
            >
              <header className="modal-header">
                <div>
                  <Dialog.Title>{previousVersion ? "更新插件" : "安装插件"}</Dialog.Title>
                  <Dialog.Description>
                    {review.manifest.name} · {previousVersion ? `${previousVersion} → ` : ""}
                    {review.version}
                  </Dialog.Description>
                </div>
                <Dialog.Close className="icon-button" aria-label="关闭插件安装窗口">
                  <X size={18} />
                </Dialog.Close>
              </header>
              <div className="plugin-install-body">
                {installStatus === "review" && (
                  <>
                    <p>安装完成后，可在“已安装”中查看权限并启用插件。</p>
                    <p className="plugin-install-summary">{review.manifest.description}</p>
                    {review.id === "lumo.skydive" && <p>{skydivePermissionNotice}</p>}
                    <h3>所需权限</h3>
                    {review.manifest.permissions.length ? (
                      <ul className="plugin-install-permissions">
                        {review.manifest.permissions.map((p) => (
                          <li key={p}>
                            <ShieldCheck size={15} />
                            <span>{permissionNames[p] || p}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>此插件不申请额外权限。</p>
                    )}
                    {review.notes && (
                      <details className="plugin-install-notes">
                        <summary>版本说明</summary>
                        <p>{review.notes}</p>
                      </details>
                    )}
                  </>
                )}
                {installStatus === "succeeded" ? (
                  <div className="plugin-install-success" role="status">
                    <CheckCircle2 size={30} />
                    <strong>{previousVersion ? "更新完成" : "安装完成"}</strong>
                    <p>
                      {s.plugins.find((p) => p.id === review.id)?.enabled
                        ? "已保留插件的启用状态与配置。"
                        : "请确认插件权限后启用。"}
                    </p>
                  </div>
                ) : (
                  taskId && (
                    <InstallationProgress
                      taskId={taskId}
                      operation={previousVersion ? "update" : "install"}
                    />
                  )
                )}
                {installError && <MessageFeedback>{installError}</MessageFeedback>}
              </div>
              <footer className="plugin-install-footer">
                {installStatus === "running" && <p>关闭窗口后下载继续，可从列表查看进度。</p>}
                {installStatus !== "succeeded" && (
                  <Dialog.Close className="secondary">
                    {installStatus === "review" ? "取消" : "关闭"}
                  </Dialog.Close>
                )}
                {installStatus === "succeeded" ? (
                  onInstalled &&
                  review.id !== "lumo.skydive" &&
                  !s.plugins.find((p) => p.id === review.id)?.enabled ? (
                    <UiButton
                      className="primary"
                      onClick={() => {
                        setDialogOpen(false);
                        onInstalled(review.id);
                      }}
                    >
                      查看权限并启用
                    </UiButton>
                  ) : (
                    <Dialog.Close className="primary">完成</Dialog.Close>
                  )
                ) : (
                  <UiButton
                    loading={installStatus === "running"}
                    className="primary"
                    disabled={!!busy}
                    onClick={() => void install(review)}
                  >
                    {installStatus === "running" ? (
                      <>{previousVersion ? "正在更新" : "正在安装"}</>
                    ) : installStatus === "failed" ? (
                      "重试下载"
                    ) : (
                      "确认下载"
                    )}
                  </UiButton>
                )}
              </footer>
            </Dialog.Content>
          )}
        </Dialog.Portal>
      </Dialog.Root>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </section>
  );
}
