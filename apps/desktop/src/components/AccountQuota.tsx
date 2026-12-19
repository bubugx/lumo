import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import {
  lowestQuotaRemaining,
  quotaRemaining,
  quotaResetTime,
  quotaWindows,
  type QuotaWindow,
} from "../lib/agent-usage";
import { refreshAccountQuota, useQuotaReads, type QuotaAccount } from "../lib/account-quota";
import { accountKey } from "../lib/provider-instances";
import { useHub } from "../lib/store";
import { RefreshButton } from "./RefreshButton";
import { Popover } from "./Popover";
import "../agent-usage.less";

export function AccountQuota({
  agentId,
  instanceId,
  disabled,
}: QuotaAccount & { disabled?: boolean }) {
  const key = accountKey(agentId, instanceId);
  const quota = useHub((state) => state.agentQuotas?.[key]);
  const read = useQuotaReads((state) => state[key]);
  const windows = quotaWindows(quota);
  const credits = quota?.limits?.find((limit) => limit.credits)?.credits;
  const hasBalance = credits?.unlimited || credits?.balance != null;
  const unavailable = quota?.reason || "此账号未返回订阅额度。API Key 额度请在对应服务商查看。";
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
      {quota?.updatedAt ? <p>更新于 {new Date(quota.updatedAt).toLocaleString("zh-CN")}</p> : null}
      {read?.reading ? <p role="status">正在查询订阅额度…</p> : null}
      {read?.error ? <MessageFeedback>{read.error}</MessageFeedback> : null}
      {quota?.ordinaryUsageAllowed === false && <p role="status">订阅额度当前不可用</p>}
      {!windows.length && !hasBalance && !read?.reading && !read?.error && (
        <p>{quota ? unavailable : "暂无额度数据"}</p>
      )}
      {!!windows.length && (
        <div className="usage-quota-list">
          {windows.map(({ key, name, window }) => (
            <QuotaMeter key={key} name={name} window={window} />
          ))}
        </div>
      )}
      {hasBalance && <p>额外点数 {credits?.unlimited ? "不限量" : credits?.balance}</p>}
    </section>
  );
}

export function AccountQuotaPopover({ name, ...account }: QuotaAccount & { name: string }) {
  const key = accountKey(account.agentId, account.instanceId);
  const quota = useHub((state) => state.agentQuotas?.[key]);
  const read = useQuotaReads((state) => state[key]);
  const remaining = lowestQuotaRemaining(quota);
  let status = "订阅额度";
  if (read?.reading) status = "查询中…";
  else if (read?.error) status = remaining ? `上次可用 ${remaining}` : "查询失败";
  else if (remaining) status = `最低可用 ${remaining}`;
  else if (quotaWindows(quota).length) status = "额度待刷新";
  else if (quota?.available === false || quota?.reason) status = "额度不可用";
  return (
    <Popover
      label={`${name} 订阅额度`}
      side="bottom"
      align="end"
      className="usage-detail-popover"
      onOpenChange={(opened) => {
        if (opened && !quota && !read?.error) void refreshAccountQuota(account);
      }}
      trigger={
        <UiButton
          className="text-button usage-quota-trigger"
          aria-label={`查询 ${name} 订阅额度`}
          aria-busy={read?.reading}
        >
          {status}
        </UiButton>
      }
    >
      <AccountQuota {...account} />
    </Popover>
  );
}

function QuotaMeter({ name, window }: { name: string; window: QuotaWindow }) {
  const reset = quotaResetTime(window);
  const expired = reset !== undefined && reset <= Date.now();
  const used = window.usedPercent;
  return (
    <div className="usage-quota-window" data-expired={expired || undefined}>
      <div>
        <span>{name}</span>
        <strong>{expired ? "待刷新" : `可用 ${quotaRemaining(used)}`}</strong>
      </div>
      <div
        className="usage-quota-meter"
        role="progressbar"
        aria-label={`${name}${expired ? "上次报告" : "已用比例"}`}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${used}%` }} />
      </div>
      <small>
        {expired ? "上次已用" : "已用"} {used}%
        {reset === undefined
          ? ""
          : ` · ${expired ? "已过重置时间" : `${new Date(reset).toLocaleString("zh-CN")} 重置`}`}
      </small>
    </div>
  );
}
