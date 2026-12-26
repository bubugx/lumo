import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { t as translate, useLocale } from "../lib/i18n";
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
  permissionName,
  pluginCompatibilityIssue,
  skydivePermissionNotice,
  skydiveVoiceSupported,
} from "../lib/plugin-permissions";
import { serviceAddress } from "../lib/service";
import { matchesSearch } from "./ManagementSearch";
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
export function Marketplace({
  onInstalled,
  pluginId,
}: { onInstalled?: (id: string) => void; pluginId?: string } = {}) {
  const locale = useLocale();
  const s = useHub();
  const server = serviceAddress();
  const [releases, setReleases] = useState<Release[]>();
  const [query, setQuery] = useState(pluginId ?? "");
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
  const metadata = (release: Release) =>
    release.official
      ? officialPluginMetadata(locale, release.id, release.manifest)
      : release.manifest;
  const matches = releases
    ?.map((p) => ({ p, copy: metadata(p) }))
    .filter(({ p, copy }) =>
      matchesSearch(
        query,
        p.id,
        p.packageName,
        copy.name,
        copy.description,
        p.manifest.name,
        p.manifest.description,
      ),
    );
  const reviewMetadata = review ? metadata(review) : undefined;
  useEffect(() => {
    setQuery(pluginId ?? "");
  }, [pluginId]);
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
            ? translate(
                "插件已更新，新增权限需确认后启用。",
                "Marketplace · Plugin updated. New permissions need confirmation to enable.",
              )
            : translate(
                "插件已更新，已保留启用状态。",
                "Marketplace · Plugin updated. Retained enabled status.",
              )
          : translate(
              "插件已安装，请检查权限后启用。",
              "Plugins are installed. Please check permissions to enable them.",
            ),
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
    <section className="marketplace" aria-label={translate("插件市场", "Plugin market")}>
      <div className="marketplace-address">
        <Store size={16} />
        <span>{translate("插件市场", "Plugin market")}</span>
        <UiButton
          className="secondary"
          disabled={!!busy}
          loading={busy === "refresh"}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
          {translate("检查更新", "Check Updates")}
        </UiButton>
      </div>
      <label className="marketplace-search">
        <Search size={15} />
        <UiInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={translate("搜索插件", "Search Plugins")}
          aria-label={translate("搜索插件", "Search Plugins")}
        />
      </label>
      <div
        className="marketplace-results"
        aria-busy={busy === "refresh"}
        aria-label={translate("插件列表", "Plugin List")}
      >
        <div inert={busy === "refresh"}>
          {!releases && !!error && (
            <div className="marketplace-intro">
              <strong>{translate("插件列表加载失败", "Failed to load plugin list")}</strong>
              <UiButton className="secondary" onClick={() => void refresh()}>
                {translate("重试", "Try again")}
              </UiButton>
            </div>
          )}
          {!!matches?.length && (
            <div className="marketplace-grid">
              {matches.map(({ p, copy }) => {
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
                        {copy.name}
                        {p.official && (
                          <small>
                            <ShieldCheck size={12} />
                            {translate("官方", "Official")}
                          </small>
                        )}
                      </strong>
                      <p>{copy.description}</p>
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
                        ? translate("需更新客户端", "Client to update")
                        : busy === p.id
                          ? translate("查看进度", "View Progress")
                          : installed
                            ? update
                              ? translate("更新", "Update")
                              : translate("已安装", "Installed")
                            : translate("安装", "Install")}
                    </UiButton>
                  </article>
                );
              })}
            </div>
          )}
          {releases?.length === 0 && (
            <Empty
              title={translate("暂无公开插件", "No public plugin for the time being")}
              description={translate(
                "发布并通过审核后会显示在这里。",
                "It'll be published and cleared and shown here.",
              )}
            />
          )}
          {!!releases?.length && matches?.length === 0 && (
            <Empty title={translate("没有匹配的插件", "No matching plugins")} />
          )}
        </div>
        {busy === "refresh" && (
          <LoadingOverlay
            className="marketplace-loading"
            indicator={<Loader2 size={20} className="spin" aria-hidden="true" />}
          >
            {translate("正在加载插件…", "Loading plugins...")}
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
                  <Dialog.Title>
                    {previousVersion
                      ? translate("更新插件", "Update Plugin")
                      : translate("安装插件", "Install Plugins")}
                  </Dialog.Title>
                  <Dialog.Description>
                    {reviewMetadata?.name} · {previousVersion ? `${previousVersion} → ` : ""}
                    {review.version}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="icon-button"
                  aria-label={translate("关闭插件安装窗口", "Close plugin installation window")}
                >
                  <X size={18} />
                </Dialog.Close>
              </header>
              <div className="plugin-install-body">
                {installStatus === "review" && (
                  <>
                    <p>
                      {translate(
                        "安装完成后，可在“已安装”中查看权限并启用插件。",
                        'After installation is complete, permissions can be viewed and plugins enabled in " installed ".',
                      )}
                    </p>
                    <p className="plugin-install-summary">{reviewMetadata?.description}</p>
                    {skydiveVoiceSupported(review.manifest) && <p>{skydivePermissionNotice()}</p>}
                    <h3>{translate("所需权限", "Required Permissions")}</h3>
                    {review.manifest.permissions.length ? (
                      <ul className="plugin-install-permissions">
                        {review.manifest.permissions.map((p) => (
                          <li key={p}>
                            <ShieldCheck size={15} />
                            <span>{permissionName(p)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>
                        {translate(
                          "此插件不申请额外权限。",
                          "This plugin does not require additional privileges.",
                        )}
                      </p>
                    )}
                    {review.notes && (
                      <details className="plugin-install-notes">
                        <summary>{translate("版本说明", "Version Description")}</summary>
                        <p>{review.notes}</p>
                      </details>
                    )}
                  </>
                )}
                {installStatus === "succeeded" ? (
                  <div className="plugin-install-success" role="status">
                    <CheckCircle2 size={30} />
                    <strong>
                      {previousVersion
                        ? translate("更新完成", "Update completed")
                        : translate("安装完成", "Installation Complete")}
                    </strong>
                    <p>
                      {s.plugins.find((p) => p.id === review.id)?.enabled
                        ? translate(
                            "已保留插件的启用状态与配置。",
                            "The enabling state and configuration of the plugin are retained.",
                          )
                        : translate(
                            "请确认插件权限后启用。",
                            "Enables after confirming plugin privileges.",
                          )}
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
                {installStatus === "running" && (
                  <p>
                    {translate(
                      "关闭窗口后下载继续，可从列表查看进度。",
                      "Continues to download after the window is closed, and progress can be seen from the list.",
                    )}
                  </p>
                )}
                {installStatus !== "succeeded" && (
                  <Dialog.Close className="secondary">
                    {installStatus === "review"
                      ? translate("取消", "Cancel")
                      : translate("关闭", "Close")}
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
                      {translate("查看权限并启用", "View permissions and enable")}
                    </UiButton>
                  ) : (
                    <Dialog.Close className="primary">{translate("完成", "Done")}</Dialog.Close>
                  )
                ) : (
                  <UiButton
                    loading={installStatus === "running"}
                    className="primary"
                    disabled={!!busy}
                    onClick={() => void install(review)}
                  >
                    {installStatus === "running" ? (
                      <>
                        {previousVersion
                          ? translate("正在更新", "Updating")
                          : translate("正在安装", "Installing")}
                      </>
                    ) : installStatus === "failed" ? (
                      translate("重试下载", "Retry Download")
                    ) : (
                      translate("确认下载", "Confirm Download")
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
