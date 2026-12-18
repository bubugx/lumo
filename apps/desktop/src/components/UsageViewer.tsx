import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDownWideNarrow, ChevronDown, Gauge, Info, X, RefreshCw } from "lucide-react";
import { useHub } from "../lib/store";
import {
  formatUsageNumber,
  quotaWindows,
  summarizeUsage,
  usageTrend,
  type AgentQuota,
  type QuotaWindow,
  type UsageTrendPoint,
} from "../lib/agent-usage";
import { call, errorText } from "../lib/bridge";
import { accountKey, instanceAgent } from "../lib/provider-instances";
import { Popover } from "./Popover";
import { Tooltip } from "./Tooltip";
import "../agent-usage.less";

const cachePercent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const trendDate = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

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
  const agents = (open ? [...identities] : [])
    .map(([id, identity]) => {
      const instance = (s.providerInstances || []).find(
        (item) => item.id === identity.instanceId && item.agentId === identity.agentId,
      );
      const agentName =
        s.agents.find((item) => item.id === identity.agentId)?.name || identity.agentId;
      const accountName = identity.instanceId ? instance?.name || "已移除账号" : "默认账号";
      const agentRecords = records.filter(
        (record) =>
          record.agentId === identity.agentId &&
          (record.providerInstanceId || "") === (identity.instanceId || ""),
      );
      return {
        id,
        agentName,
        accountName,
        name: `${agentName} · ${accountName}`,
        canQuery:
          supported.some((a) => a.id === identity.agentId) && (!identity.instanceId || !!instance),
        windows: quotaWindows(s.agentQuotas?.[id]),
        quotaUpdatedAt: s.agentQuotas?.[id]?.updatedAt,
        total: summarizeUsage(agentRecords),
        trend: usageTrend(agentRecords),
      };
    })
    .sort(
      (a, b) =>
        Number(b.total.known) - Number(a.total.known) ||
        b.total.total - a.total.total ||
        a.name.localeCompare(b.name, "zh-CN"),
    );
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
          <div className="usage-list-caption">
            <span>
              Token 用量 <span className="usage-caption-separator">·</span> 悬停数值查看完整数据
            </span>
            <span className="usage-sort-label">
              <ArrowDownWideNarrow size={13} />
              按累计用量排序
            </span>
          </div>
          <div
            className="usage-agent-list"
            role="region"
            aria-label="各 Agent 用量，可横向滚动"
            tabIndex={0}
          >
            <div className="usage-agent-rows">
              {agents.map(
                ({
                  id,
                  agentName,
                  accountName,
                  name,
                  total,
                  trend,
                  canQuery,
                  windows,
                  quotaUpdatedAt,
                }) => (
                  <article key={id} className="usage-agent-row" aria-label={`${name} 用量`}>
                    <div className="usage-agent-identity">
                      <h3 title={agentName}>{agentName}</h3>
                      <span title={accountName}>{accountName}</span>
                    </div>
                    <UsageMetric
                      label="累计用量"
                      value={total.known ? total.total : undefined}
                      detail={
                        total.cost !== undefined
                          ? `已报告费用 $${total.cost.toFixed(4)}`
                          : undefined
                      }
                      trend={<UsageSparkline points={trend} kind="tokens" />}
                    />
                    <UsageMetric
                      label="输入（含缓存）"
                      value={total.known ? total.input : undefined}
                    />
                    <UsageMetric
                      label="输出（含推理）"
                      value={total.known ? total.output : undefined}
                    />
                    <div className="usage-metric usage-cache-metric">
                      <small>缓存命中率</small>
                      <div className="usage-metric-main">
                        <Popover
                          label={`${name} 缓存明细`}
                          side="bottom"
                          align="end"
                          className="usage-detail-popover"
                          trigger={
                            <UiButton
                              className="usage-cache-trigger"
                              aria-label={`查看 ${name} 缓存明细`}
                            >
                              <strong>
                                {total.cache ? cachePercent.format(total.cache.ratio) : "—"}
                              </strong>
                              <ChevronDown size={11} />
                            </UiButton>
                          }
                        >
                          <h3>缓存读取明细</h3>
                          {total.cache ? (
                            <>
                              <p className="usage-cache-summary">
                                缓存读取占比{" "}
                                <strong>{cachePercent.format(total.cache.ratio)}</strong>
                              </p>
                              <p data-selectable="true">
                                读取 {total.cache.read.toLocaleString("zh-CN")} / 输入{" "}
                                {total.cache.input.toLocaleString("zh-CN")} Token
                              </p>
                              {total.cache.input < total.input && <p>仅含已报告缓存的输入</p>}
                            </>
                          ) : (
                            <p>暂无任务返回的缓存读取数据</p>
                          )}
                          {total.cache && total.cacheByProfile.length > 1 && (
                            <div className="usage-cache-profiles">
                              <h4>按模型配置查看</h4>
                              {total.cacheByProfile.map(
                                ({ profileId, read, input, total: all }) => (
                                  <div key={profileId} className="usage-cache-profile">
                                    <strong>
                                      {profileId
                                        ? s.profiles.find((p) => p.id === profileId)?.name ||
                                          "已移除的配置"
                                        : "CLI 默认配置"}
                                    </strong>
                                    <span
                                      title={
                                        input
                                          ? `${read.toLocaleString("zh-CN")} / ${input.toLocaleString("zh-CN")} Token`
                                          : undefined
                                      }
                                    >
                                      {input
                                        ? `${cachePercent.format(read / input)} · ${formatUsageNumber(read)} / ${formatUsageNumber(input)}${input < all ? "（部分输入）" : ""}`
                                        : "未报告缓存读取量"}
                                    </span>
                                  </div>
                                ),
                              )}
                            </div>
                          )}
                        </Popover>
                        <UsageSparkline points={trend} kind="cacheRatio" />
                      </div>
                      <span
                        className="usage-metric-detail"
                        title={
                          total.cache
                            ? `缓存读取 / 已报告缓存的输入${total.cache.input < total.input ? "（部分输入）" : ""}`
                            : undefined
                        }
                      >
                        {total.cache
                          ? `${formatUsageNumber(total.cache.read)} / ${formatUsageNumber(total.cache.input)}${total.cache.input < total.input ? " *" : ""}`
                          : "未报告缓存"}
                      </span>
                    </div>
                    <div className="usage-agent-action">
                      {canQuery && (
                        <Popover
                          label={`${name} 订阅额度`}
                          side="bottom"
                          align="end"
                          className="usage-detail-popover"
                          trigger={
                            <UiButton
                              className="text-button usage-quota-trigger"
                              loading={reading === id}
                              disabled={!!reading}
                              onClick={() => void refresh(id)}
                              aria-label={`查询 ${name} 订阅额度`}
                            >
                              <RefreshCw size={13} />
                              订阅额度
                            </UiButton>
                          }
                        >
                          <h3>原生账号订阅额度</h3>
                          {quotaUpdatedAt && (
                            <p>{new Date(quotaUpdatedAt).toLocaleString("zh-CN")} 查询</p>
                          )}
                          {reading === id && <p role="status">正在查询订阅额度…</p>}
                          {!!windows.length && (
                            <div className="usage-quota-list">
                              {windows.map(({ key, name, window }) => (
                                <Quota key={key} name={name} window={window} />
                              ))}
                            </div>
                          )}
                          {errors[id] && <MessageFeedback>{errors[id]}</MessageFeedback>}
                        </Popover>
                      )}
                    </div>
                  </article>
                ),
              )}
            </div>
          </div>
          <div className="usage-footer">
            <Tooltip label="曲线展示最近 14 个会话或任务的最新用量，按更新时间从左至右排列；缓存命中率仅使用已报告的缓存读取量与对应输入，缺少数据时留空。">
              <span className="usage-trend-note" tabIndex={0}>
                <Info size={12} />
                近期用量与缓存趋势
              </span>
            </Tooltip>
            <span className="usage-scroll-hint">左右滚动查看完整统计</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function UsageMetric({
  label,
  value,
  detail,
  trend,
}: {
  label: string;
  value?: number;
  detail?: string;
  trend?: ReactNode;
}) {
  const full =
    value !== undefined ? `${value.toLocaleString("zh-CN")} Token` : "暂无任务返回的 Token 用量";
  return (
    <div className="usage-metric">
      <small>{label}</small>
      <div className="usage-metric-main">
        <strong title={full} aria-label={`${label} ${full}`} data-selectable="true">
          {value !== undefined ? formatUsageNumber(value) : "—"}
        </strong>
        {trend}
      </div>
      <span className="usage-metric-detail" title={detail}>
        {detail || "\u00a0"}
      </span>
    </div>
  );
}

function UsageSparkline({
  points,
  kind,
}: {
  points: UsageTrendPoint[];
  kind: "tokens" | "cacheRatio";
}) {
  const values = points.map((point) => point[kind]);
  const measured = values.filter((value): value is number => value !== undefined);
  if (!measured.length) return <span className="usage-sparkline-empty" aria-hidden="true" />;
  const width = 72;
  const height = 30;
  const padding = 3;
  const max = kind === "cacheRatio" ? 1 : Math.max(...measured, 1);
  const coordinates = values.map((value, index) =>
    value === undefined
      ? undefined
      : {
          x:
            values.length === 1
              ? width / 2
              : padding + (index * (width - padding * 2)) / (values.length - 1),
          y: height - padding - (value / max) * (height - padding * 2),
        },
  );
  let connected = false;
  const path = coordinates
    .map((point) => {
      if (!point) {
        connected = false;
        return "";
      }
      const command = `${connected ? "L" : "M"}${point.x.toFixed(2)},${point.y.toFixed(2)}`;
      connected = true;
      return command;
    })
    .join(" ");
  const label = kind === "tokens" ? "近期用量趋势" : "缓存命中率趋势";
  const last = values.reduce<number>(
    (latest, value, index) => (value === undefined ? latest : index),
    -1,
  );
  return (
    <svg
      className={`usage-sparkline usage-sparkline-${kind}`}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${label}，${measured.length} 条记录`}
    >
      <title>{label} · 按更新时间排列</title>
      <path className="usage-sparkline-baseline" d={`M3,${height - padding} H${width - padding}`} />
      <path d={path} />
      {coordinates.map(
        (point, index) =>
          point && (
            <g key={index}>
              <circle
                cx={point.x}
                cy={point.y}
                r={index === last || (!coordinates[index - 1] && !coordinates[index + 1]) ? 2 : 0}
              />
              <circle className="usage-sparkline-hit" cx={point.x} cy={point.y} r={5}>
                <title>
                  {trendDate.format(points[index].at)} ·{" "}
                  {kind === "tokens"
                    ? `${values[index]!.toLocaleString("zh-CN")} Token`
                    : cachePercent.format(values[index]!)}
                </title>
              </circle>
            </g>
          ),
      )}
    </svg>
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
