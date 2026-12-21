import {
  formatQuotaPercent,
  quotaLevel,
  quotaRemaining,
  quotaResetTime,
  quotaWindows,
  type AgentQuota,
  type QuotaWindow,
} from "../lib/agent-usage";
import {
  refreshAccountQuota,
  useQuotaReads,
  type QuotaAccount,
  type QuotaRead,
} from "../lib/account-quota";
import { accountKey } from "../lib/provider-instances";
import { useHub } from "../lib/store";
import { RefreshButton } from "./RefreshButton";
import "../agent-usage.less";

export function AccountQuota({
  agentId,
  instanceId,
  disabled,
}: QuotaAccount & { disabled?: boolean }) {
  const key = accountKey(agentId, instanceId);
  const quota = useHub((state) => state.agentQuotas?.[key]);
  const read = useQuotaReads((state) => state[key]);
  return (
    <section className="account-quota" aria-label="订阅额度">
      <header className="account-quota-header">
        <h3>订阅额度</h3>
        <RefreshButton
          className="text-button"
          disabled={disabled}
          loading={read?.reading}
          onRefresh={() => refreshAccountQuota({ agentId, instanceId })}
        >
          刷新额度
        </RefreshButton>
      </header>
      <QuotaReadings quota={quota} read={read} />
      {quota?.updatedAt ? (
        <p className="account-quota-updated">
          更新于 {new Date(quota.updatedAt).toLocaleString("zh-CN")}
        </p>
      ) : null}
    </section>
  );
}

export function QuotaReadings({
  quota,
  read,
  now = Date.now(),
}: {
  quota?: AgentQuota;
  read?: QuotaRead;
  now?: number;
}) {
  const windows = quotaWindows(quota);
  const credits = quota?.limits?.find(
    ({ credits }) => credits?.unlimited || credits?.balance != null,
  )?.credits;
  return (
    <>
      {read?.reading && !windows.length && <p role="status">正在查询订阅额度…</p>}
      {read?.error && <p role="status">{read.error}</p>}
      {quota?.ordinaryUsageAllowed === false && <p role="status">订阅额度当前不可用</p>}
      {!windows.length && !credits && !read?.reading && !read?.error && (
        <p>{quota?.reason || (quota ? "当前账号未返回订阅额度。" : "暂无额度数据")}</p>
      )}
      {!!windows.length && (
        <div className="usage-quota-list">
          {windows.map(({ key, name, window }) => (
            <QuotaMeter key={key} name={name} window={window} now={now} previous={!!read?.error} />
          ))}
        </div>
      )}
      {credits && (
        <p>
          {read?.error ? "上次额外点数" : "额外点数"}{" "}
          {credits.unlimited ? "不限量" : credits.balance}
        </p>
      )}
    </>
  );
}

const resetDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function QuotaMeter({
  name,
  window,
  now,
  previous,
}: {
  name: string;
  window: QuotaWindow;
  now: number;
  previous: boolean;
}) {
  const reset = quotaResetTime(window);
  const expired = reset !== undefined && reset <= now;
  const used = window.usedPercent;
  const remaining = 100 - used;
  return (
    <div
      className="usage-quota-window"
      data-expired={expired || undefined}
      data-usage-level={quotaLevel(used)}
    >
      <div className="usage-quota-window-label">
        <span>{name}</span>
        <strong>
          {expired ? "待刷新" : `${previous ? "上次剩余" : "剩余"} ${quotaRemaining(used)}`}
        </strong>
      </div>
      <div
        className="usage-quota-meter"
        role="progressbar"
        aria-label={`${name}${expired || previous ? "上次剩余比例" : "剩余比例"}`}
        aria-valuenow={remaining}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${remaining}%` }} />
      </div>
      <div className="usage-quota-window-meta">
        {reset !== undefined && (
          <span>{expired ? "已过重置时间" : `${resetDate.format(reset)} 重置`}</span>
        )}
        <span>
          {expired ? "上次剩余" : "已用"}{" "}
          {expired ? quotaRemaining(used) : formatQuotaPercent(used)}
        </span>
      </div>
    </div>
  );
}
