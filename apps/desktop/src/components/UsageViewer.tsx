import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import * as Dialog from "@radix-ui/react-dialog";
import { Gauge, X, RefreshCw } from "lucide-react";
import { useHub } from "../lib/store";
import {
  quotaWindows,
  summarizeUsage,
  type AgentQuota,
  type QuotaWindow,
} from "../lib/agent-usage";
import { call, errorText } from "../lib/bridge";
import { accountKey, instanceAgent } from "../lib/provider-instances";
import "../agent-usage.less";

const cachePercent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

// Only present measurements that a CLI actually reported. Unsupported account
// balance endpoints must not turn the UI into a list of unavailable values.
export function UsageViewer() {
  const s = useHub(
    useShallow(
      ({ agents, detections, profiles, providerInstances, agentQuotas, usageRecords }) => ({
        agents,
        detections,
        profiles,
        providerInstances,
        agentQuotas,
        usageRecords,
      }),
    ),
  );
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const supported = s.agents.filter(
    (a) =>
      ["codex", "claude"].includes(a.protocol) &&
      s.detections.some((d) => d.id === a.id && d.installed),
  );
  // Without an installed CLI, one historical measurement still enables the trigger.
  const visible = useMemo(() => {
    if (supported.length) return true;
    for (const key in s.usageRecords) {
      const record = s.usageRecords[key];
      if (record.scope !== "context" && record.totalTokens !== undefined) return true;
    }
    return false;
  }, [supported.length, s.usageRecords]);
  if (!visible) return null;
  const records = open ? Object.values(s.usageRecords || {}) : [];
  const identities = new Map<string, { agentId: string; instanceId?: string }>();
  for (const record of records)
    if (record.scope !== "context" && record.totalTokens !== undefined)
      identities.set(accountKey(record.agentId, record.providerInstanceId), {
        agentId: record.agentId,
        instanceId: record.providerInstanceId,
      });
  for (const agent of supported) identities.set(agent.id, { agentId: agent.id });
  for (const instance of s.providerInstances || [])
    if (supported.some((a) => a.id === instance.agentId))
      identities.set(accountKey(instance.agentId, instance.id), {
        agentId: instance.agentId,
        instanceId: instance.id,
      });
  const agents = (open ? [...identities] : []).map(([id, identity]) => {
    const instance = (s.providerInstances || []).find(
      (item) => item.id === identity.instanceId && item.agentId === identity.agentId,
    );
    const agent = s.agents.find((item) => item.id === identity.agentId);
    return {
      id,
      ...identity,
      name: `${agent?.name || identity.agentId}${identity.instanceId ? ` · ${instance?.name || "已移除账号"}` : " · 默认账号"}`,
      canQuery:
        supported.some((a) => a.id === identity.agentId) && (!identity.instanceId || !!instance),
      windows: quotaWindows(s.agentQuotas?.[id]),
      quotaUpdatedAt: s.agentQuotas?.[id]?.updatedAt,
      total: summarizeUsage(
        records.filter(
          (record) =>
            record.agentId === identity.agentId &&
            (record.providerInstanceId || "") === (identity.instanceId || ""),
        ),
      ),
    };
  });
  const refresh = async (id: string) => {
    const identity = identities.get(id);
    const base = useHub.getState().agents.find((a) => a.id === identity?.agentId);
    if (!base || reading) return;
    setReading(id);
    setErrors((previous) => ({ ...previous, [id]: "" }));
    try {
      const agent = instanceAgent(base, useHub.getState().providerInstances, identity?.instanceId);
      const quota = await call<AgentQuota & { reason?: string }>("agent_quota", { agent });
      useHub.getState().update({
        agentQuotas: {
          ...useHub.getState().agentQuotas,
          [id]: { ...quota, updatedAt: Date.now() },
        },
      });
      if (!quotaWindows(quota).length)
        setErrors((previous) => ({
          ...previous,
          [id]:
            quota.reason ||
            "此登录方式未返回订阅额度。API Key 额度请在对应服务商查询；任务用量仍会记录。",
        }));
    } catch (e) {
      setErrors((previous) => ({ ...previous, [id]: errorText(e) }));
    } finally {
      setReading("");
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <UiButton type="button" className="icon-button" title="用量统计" aria-label="用量统计">
          <Gauge size={16} />
        </UiButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content className="modal agent-usage-modal">
          <div className="modal-header">
            <Dialog.Title>用量统计</Dialog.Title>
            <Dialog.Close asChild>
              <UiButton className="icon-button" aria-label="关闭用量查看器">
                <X size={17} />
              </UiButton>
            </Dialog.Close>
          </div>
          <Dialog.Description className="usage-description">
            用量来自任务实际返回的数据。订阅额度来自原生账号，不包含自定义 API Key 的余额。
          </Dialog.Description>
          <div className="usage-agent-list">
            {agents.map(({ id, name, total, canQuery, windows, quotaUpdatedAt }) => (
              <article key={id} className="usage-agent-card" aria-label={`${name} 用量`}>
                <div className="usage-card-heading">
                  <h3>{name}</h3>
                  {canQuery && (
                    <UiButton
                      loading={reading === id}
                      className="text-button"
                      disabled={!!reading}
                      onClick={() => void refresh(id)}
                      aria-label={`查询 ${name} 订阅额度`}
                    >
                      <RefreshCw size={13} />
                      查询订阅额度
                    </UiButton>
                  )}
                </div>
                {total.known ? (
                  <div className="usage-token-grid">
                    <div>
                      <small>累计用量</small>
                      <strong>{total.total.toLocaleString()}</strong>
                    </div>
                    <div>
                      <small>输入（含缓存）</small>
                      <strong>{total.input.toLocaleString()}</strong>
                    </div>
                    <div>
                      <small>输出（含推理）</small>
                      <strong>{total.output.toLocaleString()}</strong>
                    </div>
                  </div>
                ) : (
                  <p className="usage-muted">暂无任务返回的 Token 用量</p>
                )}
                {total.cache && (
                  <p className="usage-cache">
                    <strong>缓存读取占比 {cachePercent.format(total.cache.ratio)}</strong>
                    <span>
                      读取 {total.cache.read.toLocaleString()} / 输入{" "}
                      {total.cache.input.toLocaleString()} Token
                      {total.cache.input < total.input && "（仅含已报告缓存的输入）"}
                    </span>
                  </p>
                )}
                {total.cache && total.cacheByProfile.length > 1 && (
                  <details className="usage-cache-profiles">
                    <summary>按模型配置查看</summary>
                    {total.cacheByProfile.map(({ profileId, read, input, total: all }) => (
                      <div key={profileId} className="usage-cache">
                        <strong>
                          {profileId
                            ? s.profiles.find((p) => p.id === profileId)?.name || "已移除的配置"
                            : "CLI 默认配置"}
                        </strong>
                        {input ? (
                          <span>
                            {cachePercent.format(read / input)} · {read.toLocaleString()} /{" "}
                            {input.toLocaleString()} Token
                            {input < all && "（部分输入）"}
                          </span>
                        ) : (
                          <span>未报告缓存读取量</span>
                        )}
                      </div>
                    ))}
                  </details>
                )}
                {total.cost !== undefined && (
                  <p className="usage-muted">已报告费用：${total.cost.toFixed(4)}</p>
                )}
                {!!windows.length && (
                  <div className="usage-quota-list" aria-label="原生账号订阅额度">
                    <small>
                      原生账号订阅额度
                      {quotaUpdatedAt
                        ? ` · ${new Date(quotaUpdatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 查询`
                        : ""}
                    </small>
                    {windows.map(({ key, name, window }) => (
                      <Quota key={key} name={name} window={window} />
                    ))}
                  </div>
                )}
                {errors[id] && <MessageFeedback>{errors[id]}</MessageFeedback>}
              </article>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function Quota({ name, window }: { name: string; window: QuotaWindow }) {
  const reset = window.resetsAt
    ? typeof window.resetsAt === "number"
      ? new Date(window.resetsAt * 1000)
      : new Date(window.resetsAt)
    : undefined;
  const used = window.usedPercent;
  return (
    <div className="usage-quota-window">
      <div>
        <span>{name}</span>
        <strong>可用 {Number((100 - used).toFixed(1))}%</strong>
      </div>
      <div
        className="usage-quota-meter"
        role="progressbar"
        aria-label={`${name}已用比例`}
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${used}%` }} />
      </div>
      <small>
        已用 {used}%
        {reset && Number.isFinite(reset.getTime())
          ? ` · ${reset.toLocaleString("zh-CN")} 恢复`
          : ""}
      </small>
    </div>
  );
}
