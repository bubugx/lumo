import {
  executionIsolationLabel,
  executionVerificationStatus,
  type ExecutionSite,
} from "@lumo/protocol/execution-site";
import { getLocale, t } from "../lib/i18n";
import "./ExecutionSiteDetails.less";

export function ExecutionSiteDetails({
  site,
  offline = false,
  pendingStop = false,
  planned = false,
  workspaceStatus,
}: {
  site?: ExecutionSite;
  offline?: boolean;
  pendingStop?: boolean;
  planned?: boolean;
  workspaceStatus?: string;
}) {
  const recorded = site?.verification;
  const date = recorded ? new Date(recorded.at) : undefined;
  const hasDate = date && Number.isFinite(date.getTime());
  const directoryLabel = planned
    ? t("计划工作目录", "Planned working directory")
    : site?.locationSource === "queue"
      ? t("已准备的工作目录", "Prepared working directory")
      : site?.locationSource === "workspace"
        ? t("工作区记录的目录", "Recorded workspace directory")
        : t("执行工作目录", "Run working directory");
  const workspaceLabels: Record<string, string> = {
    released: t("工作区已释放", "Workspace released"),
    releasing: t("正在释放工作区", "Releasing workspace"),
    restoring: t("正在恢复工作区", "Restoring workspace"),
    "cleanup-error": t("工作区清理待处理", "Workspace cleanup needs attention"),
  };
  const workspaceLabel = workspaceStatus && workspaceLabels[workspaceStatus];
  return (
    <section className="execution-site-details" aria-label={t("执行现场", "Execution workspace")}>
      <header>
        <strong>{t("执行现场", "Execution workspace")}</strong>
        {offline && (
          <small className="execution-site-offline">{t("执行电脑离线", "Host offline")}</small>
        )}
      </header>
      <dl>
        <div>
          <dt>{t("隔离方式", "Isolation")}</dt>
          <dd>{executionIsolationLabel(site?.isolation || "unknown", t)}</dd>
        </div>
        <div>
          <dt>
            {offline
              ? t("上次宿主核验", "Last known host verification")
              : t("最近宿主核验", "Latest host verification")}
          </dt>
          <dd>
            <span>
              {recorded
                ? executionVerificationStatus(recorded.status, t, recorded.source)
                : planned
                  ? t("待派发后核验", "Pending dispatch")
                  : t("暂无宿主核验记录", "No host verification recorded")}
            </span>
            {hasDate && (
              <time dateTime={date.toISOString()}>
                {new Intl.DateTimeFormat(getLocale(), {
                  dateStyle: "medium",
                  timeStyle: "medium",
                }).format(date)}
              </time>
            )}
          </dd>
        </div>
        <div className="execution-site-directory">
          <dt>{directoryLabel}</dt>
          <dd>
            {site?.directory ? (
              <code dir="ltr">{site.directory}</code>
            ) : planned ? (
              t("派发时由宿主确定", "Determined by the host at dispatch")
            ) : (
              t("目录未记录", "Directory not recorded")
            )}
          </dd>
        </div>
        {!!site?.additionalDirectories?.length && (
          <div className="execution-site-directory">
            <dt>{t("附加目录", "Additional directories")}</dt>
            <dd>
              {site.additionalDirectories.map((directory) => (
                <code key={directory} dir="ltr">
                  {directory}
                </code>
              ))}
            </dd>
          </div>
        )}
      </dl>
      {workspaceLabel && <p>{workspaceLabel}</p>}
      {pendingStop && recorded?.status !== "stopping" && (
        <p role="status">{executionVerificationStatus("stopping", t)}</p>
      )}
      {recorded?.detail && <p>{recorded.detail}</p>}
    </section>
  );
}
