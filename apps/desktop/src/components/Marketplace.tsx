import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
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
const permissionNames: Record<string, string> = {
  "deploy.read": "查看全局服务器、部署环境和当前会话的执行记录",
  "deploy.manage": "管理 SSH 连接及凭据，在所选环境执行远端命令、管理服务和传输文件",
  "execution.read": "读取本机所有 Agent 的执行轨迹元数据",
  "execution.history": "读取本机编程工具历史记录（仅在选择工具历史时读取）",
  "execution.projects": "访问并经项目授权修改智能体配置文件",
  "workspace.read": "读取项目文件",
  "composer.write": "填写对话草稿",
  "design.read": "读取本机设计项目、图层与设计系统",
  "design.write": "创建、修改本机设计项目并导出设计文件",
  "requirements.read": "查看需求文档、评论和处理活动",
  "requirements.write": "创建和编辑需求、评论、状态及会话关联",
  "editor.ai": "使用客户端配置的模型与角色辅助编辑文档（仅在主动生成时发送内容）",
  "session.read": "读取当前会话标识、群聊成员、执行状态与文字输出",
  "figma.read": "连接 Figma 并读取设计稿、图层及预览",
  storage: "保存插件数据",
  "knowledge.read": "检索知识库",
  "knowledge.write": "导入和编辑知识库",
};
export function Marketplace() {
  const s = useHub();
  const server = serviceAddress();
  const [releases, setReleases] = useState<Release[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("refresh");
  const [taskId, setTaskId] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [installStatus, setInstallStatus] = useState<"review" | "running" | "succeeded" | "failed">("review");
  const [installError, setInstallError] = useState("");
  const [previousVersion, setPreviousVersion] = useState<string>();
  const installing = useRef(false);
  const mounted = useRef(true);
  const fetching = useRef(false);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const [review, setReview] = useState<Release>();
  useEffect(() => { setDialogOpen(false); }, [s.page]);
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
      const previous = useHub
        .getState()
        .plugins.find((p) => p.id === plugin.id);
      if (previous) plugin.enabled = previous.enabled;
      s.update({
        plugins: [
          ...useHub.getState().plugins.filter((p) => p.id !== plugin.id),
          plugin,
        ],
      });
      await useHub.getState().save();
      if (mounted.current) setInstallStatus("succeeded");
      s.notify(
        previous
          ? "插件已更新，已保留启用状态。"
          : "插件已安装，请检查权限后启用。",
      );
    } catch (e) {
      if (mounted.current) { setInstallError(errorText(e)); setInstallStatus("failed"); }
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
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} className={busy === "refresh" ? "spin" : ""} />
          检查更新
        </UiButton>
      </div>
      {busy === "refresh" && (
        <div
          className="marketplace-loading"
          role="status"
          style={{
            display: "flex",
            gap: 10,
            alignItems: "center",
            padding: 24,
          }}
        >
          <Loader2 size={18} className="spin" />
          正在加载插件…
        </div>
      )}
      {!releases && !!error && (
        <div className="marketplace-intro">
          <strong>插件列表加载失败</strong>
          <UiButton className="secondary" onClick={() => void refresh()}>
            重试
          </UiButton>
        </div>
      )}
      {releases && (
        <>
          <label className="marketplace-search">
            <Search size={15} />
            <UiInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索插件"
              aria-label="搜索插件"
            />
          </label>
          <div className="marketplace-grid">
            {releases
              .filter((p) =>
                `${p.manifest.name} ${p.manifest.description}`
                  .toLowerCase()
                  .includes(query.toLowerCase()),
              )
              .map((p) => {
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
                      <small>
                        {p.author} · v{p.version}
                      </small>
                    </div>
                    <UiButton
                      className="secondary"
                      disabled={(!!busy && busy !== p.id) || (busy !== p.id && !!installed && !update)}
                      onClick={(event) => {
                        dialogTrigger.current = event.currentTarget;
                        if (busy !== p.id) {
                          setReview(p); setPreviousVersion(installed?.manifest.version);
                          setTaskId(""); setInstallError(""); setInstallStatus("review");
                        }
                        setDialogOpen(true);
                      }}
                    >
                      {busy === p.id ? <Loader2 size={14} className="spin"/> : <Download size={14} />}
                      {busy === p.id ? "查看进度" : installed ? (update ? "更新" : "已安装") : "安装"}
                    </UiButton>
                  </article>
                );
              })}
          </div>
          {releases.length === 0 && (
            <Empty title="暂无公开插件" description="发布并通过审核后会显示在这里。" />
          )}
        </>
      )}
      <Dialog.Root open={dialogOpen && !!review} onOpenChange={setDialogOpen}>
        <Dialog.Portal><Dialog.Overlay className="modal-shade"/>
          {review && <Dialog.Content className="modal plugin-install-dialog" onCloseAutoFocus={event => { event.preventDefault(); dialogTrigger.current?.focus(); }}>
            <header className="modal-header">
              <div><Dialog.Title>{previousVersion ? "更新插件" : "安装插件"}</Dialog.Title>
                <Dialog.Description>{review.manifest.name} · {previousVersion ? `${previousVersion} → ` : ""}{review.version}</Dialog.Description>
              </div>
              <Dialog.Close className="icon-button" aria-label="关闭插件安装窗口"><X size={18}/></Dialog.Close>
            </header>
            <div className="plugin-install-body">
              {installStatus === "review" && <>
                <p className="plugin-install-summary">{review.manifest.description}</p>
                <h3>所需权限</h3>
                {review.manifest.permissions.length ? <ul className="plugin-install-permissions">{review.manifest.permissions.map(p=><li key={p}><ShieldCheck size={15}/><span>{permissionNames[p] || p}</span></li>)}</ul> : <p>此插件不申请额外权限。</p>}
                {review.notes && <details className="plugin-install-notes"><summary>版本说明</summary><p>{review.notes}</p></details>}
              </>}
              {installStatus === "succeeded" ? <div className="plugin-install-success" role="status"><CheckCircle2 size={30}/><strong>{previousVersion ? "更新完成" : "安装完成"}</strong><p>{previousVersion ? "已保留插件的启用状态与配置。" : "请在已安装列表中检查权限并启用插件。"}</p></div> : taskId && <InstallationProgress taskId={taskId} operation={previousVersion ? "update" : "install"}/>}
              {installError && <MessageFeedback>{installError}</MessageFeedback>}
            </div>
            <footer className="plugin-install-footer">
              {installStatus === "running" && <p>关闭窗口后下载继续，可从列表查看进度。</p>}
              {installStatus !== "succeeded" && <Dialog.Close className="secondary">{installStatus === "review" ? "取消" : "关闭"}</Dialog.Close>}
              {installStatus === "succeeded" ? <Dialog.Close className="primary">完成</Dialog.Close> : <UiButton className="primary" disabled={!!busy} onClick={()=>void install(review)}>{installStatus === "running" ? <><Loader2 size={14} className="spin"/>{previousVersion ? "正在更新" : "正在安装"}</> : installStatus === "failed" ? "重试下载" : "确认下载"}</UiButton>}
            </footer>
          </Dialog.Content>}
        </Dialog.Portal>
      </Dialog.Root>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
    </section>
  );
}
