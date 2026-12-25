import { Select } from "@lumo/ui/select";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Input, MessageFeedback } from "@lumo/ui";
import type { EChartsCoreOption } from "echarts/core";
import { Chart } from "./AnalyticsChart";
import {
  Donut,
  DistributionToggle,
  distributionColors,
  type DistributionView,
} from "./AnalyticsDistribution";
import { LoadingState } from "./LoadingState";
import { AdminPagination, useListPagination } from "./AdminPagination";

const labels = {
  opens: "打开次数",
  toolCalls: "工具调用",
  activeInstallations: "活跃设备估计",
  successRate: "工具成功率",
};
const count = (n: number) => n.toLocaleString("zh-CN");
const calls = (row) => row.toolCompleted + row.toolFailed;
const rate = (row) => (calls(row) ? (row.toolCompleted / calls(row)) * 100 : null);
const percent = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);

export function PluginAnalytics({ request, days, platform, revision }) {
  const [pluginId, setPluginId] = useState("");
  const [query, setQuery] = useState("");
  const [metric, setMetric] = useState("opens");
  const [view, setView] = useState<DistributionView>("chart");
  const [distributionMetric, setDistributionMetric] = useState<"opens" | "toolCalls">("opens");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<any>({});
  const [catalog, setCatalog] = useState<any[]>([]);
  const requester = useRef(request);
  requester.current = request;
  const identity = JSON.stringify([days, platform, pluginId]);
  useEffect(() => {
    let active = true;
    setResult({ identity, busy: true });
    const params = new URLSearchParams({ days: String(days), platform });
    if (pluginId) params.set("pluginId", pluginId);
    requester.current(`/v1/admin/analytics/plugins?${params}`).then(
      (data) => {
        if (active) {
          setCatalog((previous) =>
            data.items.some((row) => row.id === pluginId)
              ? data.items
              : [...data.items, ...previous.filter((row) => row.id === pluginId)],
          );
          setResult({ identity, data, busy: false });
        }
      },
      (error) => {
        if (active) setResult({ identity, error: error.message, busy: false });
      },
    );
    return () => {
      active = false;
    };
  }, [identity, days, platform, pluginId, revision, attempt]);
  const data = result.identity === identity ? result.data : undefined;
  const busy = (!data && !result.error) || result.identity !== identity || result.busy;
  const selected = catalog.find((row) => row.id === pluginId);
  const name = pluginId ? selected?.name || pluginId : "全部插件";
  const distributionValue = (row) => (distributionMetric === "opens" ? row.opens : calls(row));
  const shown = (data?.items || [])
    .filter((row) =>
      `${row.name} ${row.id} ${row.packageName}`.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => distributionValue(b) - distributionValue(a) || a.id.localeCompare(b.id));
  const colorIds = (data?.items || []).map((row) => row.id).sort();
  const distributionData = shown.map((row) => ({
    id: row.id,
    name: row.name,
    value: distributionValue(row),
    color: distributionColors[colorIds.indexOf(row.id) % distributionColors.length],
  }));
  const distributionTotal = distributionData.reduce((total, row) => total + row.value, 0);
  const dailyPages = useListPagination<any>(data?.daily || [], identity);
  const pluginPages = useListPagination<any>(
    shown,
    JSON.stringify([identity, distributionMetric, query.trim().toLowerCase()]),
  );
  const option = useMemo<EChartsCoreOption>(
    () => ({
      color: ["#7769b2"],
      grid: { left: 10, right: 16, top: 18, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        renderMode: "richText",
        valueFormatter: (value) =>
          metric === "successRate" ? percent(value as number) : count(value as number),
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: data?.daily.map((row) => row.day) || [],
        axisLabel: { formatter: (day) => day.slice(5), hideOverlap: true },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#e8e8e8" } },
      },
      yAxis: {
        type: "value",
        minInterval: metric === "successRate" ? undefined : 1,
        ...(metric === "successRate"
          ? { min: 0, max: 100, axisLabel: { formatter: "{value}%" } }
          : {}),
        splitLine: { lineStyle: { color: "#eee", type: "dashed" } },
      },
      series: [
        {
          type: "line",
          name: labels[metric],
          data:
            data?.daily.map((row) =>
              metric === "toolCalls"
                ? calls(row)
                : metric === "successRate"
                  ? rate(row)
                  : row[metric],
            ) || [],
          showSymbol: days <= 7,
          lineStyle: { width: 2.5 },
          areaStyle: { opacity: 0.06 },
        },
      ],
    }),
    [data, metric, days],
  );
  return (
    <section
      className="card plugin-analytics"
      aria-labelledby="plugin-analytics-title"
      aria-busy={!!busy}
    >
      <header className="analytics-heading">
        <h2 id="plugin-analytics-title">插件使用分析</h2>
        <span>沿用上方时间与平台筛选 · UTC</span>
      </header>
      <div className="plugin-analytics-controls">
        <label>
          <span>分析插件</span>
          <Select
            label="分析插件"
            value={pluginId}
            onValueChange={setPluginId}
            options={[
              { value: "", label: "全部插件" },
              ...catalog.map((row) => ({ value: row.id, label: row.name })),
            ]}
          />
        </label>
        <Input
          type="search"
          aria-label="搜索插件使用数据"
          placeholder="搜索插件名称、标识或包名"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {busy ? (
        <LoadingState label="正在读取插件使用数据…" />
      ) : result.error ? (
        <div role="alert">
          <MessageFeedback>{result.error}</MessageFeedback>
          <Button onClick={() => setAttempt((n) => n + 1)}>重试插件统计</Button>
        </div>
      ) : (
        data && (
          <>
            <div className="plugin-usage-metrics" aria-label={`${name}使用统计`}>
              {[
                ["打开次数", count(data.summary.opens), "面板加载完成并显示时计数"],
                [
                  "活跃设备估计",
                  `约 ${count(data.summary.activeInstallations)} 台`,
                  pluginId ? "按匿名设备跨日期去重" : "按匿名设备跨日期、跨插件去重",
                ],
                [
                  "工具调用",
                  count(calls(data.summary)),
                  `成功 ${count(data.summary.toolCompleted)} · 失败 ${count(data.summary.toolFailed)}`,
                ],
                ["工具成功率", percent(rate(data.summary)), "成功 /（成功 + 失败）"],
              ].map(([label, value, caption]) => (
                <article key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                  <small>{caption}</small>
                </article>
              ))}
            </div>
            {!data.summary.opens && !calls(data.summary) && (
              <Empty
                size="compact"
                title="当前范围尚无插件使用数据"
                description="支持插件明细统计的客户端上报后，将显示数据。已有插件打开总量无法追溯拆分到具体插件。"
              />
            )}
            <div className="plugin-trend-heading">
              <h3>{name} · 每日趋势</h3>
              <div className="segmented chart-metrics" role="group" aria-label="插件趋势指标">
                {Object.entries(labels).map(([id, label]) => (
                  <Button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="trend-plot">
              <Chart
                label={`${name}${labels[metric]}，近 ${data.range.days} 天每日趋势`}
                option={option}
              />
            </div>
            <details className="daily-data">
              <summary>查看插件每日数值</summary>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>日期（UTC）</th>
                      <th>打开次数</th>
                      <th>活跃设备估计</th>
                      <th>调用成功</th>
                      <th>调用失败</th>
                      <th>工具成功率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyPages.items.map((row) => (
                      <tr key={row.day}>
                        <td>{row.day}</td>
                        <td>{count(row.opens)}</td>
                        <td>{count(row.activeInstallations)}</td>
                        <td>{count(row.toolCompleted)}</td>
                        <td>{count(row.toolFailed)}</td>
                        <td>{percent(rate(row))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <AdminPagination {...dailyPages.pagination} label="插件每日数值分页" />
            </details>
            <header className="analytics-heading plugin-distribution-heading">
              <h3>插件使用分布</h3>
              <DistributionToggle label="插件使用分布" value={view} onChange={setView} />
            </header>
            <div className="distribution-controls">
              <div className="segmented" role="group" aria-label="插件分布指标">
                {(["opens", "toolCalls"] as const).map((id) => (
                  <Button
                    key={id}
                    aria-pressed={distributionMetric === id}
                    onClick={() => setDistributionMetric(id)}
                  >
                    {labels[id]}
                  </Button>
                ))}
              </div>
              <span>
                {shown.length} 个插件 · 点击名称查看趋势
                {query.trim() && " · 占比按搜索结果计算"}
              </span>
            </div>
            {view === "table" && shown.length ? (
              <div
                className="table-scroll plugin-usage-table"
                tabIndex={0}
                role="region"
                aria-label="插件使用明细，可横向滚动"
              >
                <table aria-label="各插件使用明细">
                  <thead>
                    <tr>
                      <th>插件</th>
                      <th>打开次数</th>
                      <th>活跃设备估计</th>
                      <th>工具调用</th>
                      <th>调用失败</th>
                      <th>工具成功率</th>
                      <th>{labels[distributionMetric]}占比</th>
                      <th>最近上报使用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pluginPages.items.map((row) => (
                      <tr key={row.id} data-selected={row.id === pluginId}>
                        <td>
                          <Button
                            className="plugin-usage-name"
                            aria-label={`分析 ${row.name}`}
                            aria-pressed={row.id === pluginId}
                            onClick={() => setPluginId(row.id)}
                          >
                            <strong>{row.name}</strong>
                            <small>{row.id}</small>
                          </Button>
                        </td>
                        <td>{count(row.opens)}</td>
                        <td>{count(row.activeInstallations)}</td>
                        <td>{count(calls(row))}</td>
                        <td>{count(row.toolFailed)}</td>
                        <td>{percent(rate(row))}</td>
                        <td>
                          {percent(
                            distributionTotal
                              ? (distributionValue(row) / distributionTotal) * 100
                              : null,
                          )}
                        </td>
                        <td>
                          {row.lastUsedAt
                            ? new Date(row.lastUsedAt).toLocaleString("zh-CN", {
                                dateStyle: "short",
                                timeStyle: "short",
                              })
                            : "尚无上报"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : view === "chart" && distributionTotal ? (
              <div className="plugin-distribution">
                <Donut
                  label={`各插件${labels[distributionMetric]}分布`}
                  value={count(distributionTotal)}
                  caption={labels[distributionMetric]}
                  data={distributionData}
                  selectedId={pluginId}
                  onSelect={setPluginId}
                />
              </div>
            ) : (
              <Empty
                size="compact"
                title={
                  !shown.length
                    ? query.trim()
                      ? "没有匹配的插件"
                      : "暂无插件"
                    : `当前范围尚无插件${labels[distributionMetric]}数据`
                }
                description={
                  !shown.length
                    ? query.trim()
                      ? "尝试搜索插件名称、标识或包名。"
                      : "插件登记或客户端首次上报后将在此显示。"
                    : "可切换分布指标或表格查看详情；支持插件明细统计的客户端上报后将显示占比。"
                }
              />
            )}
            {view === "table" && (
              <AdminPagination {...pluginPages.pagination} label="插件使用明细分页" />
            )}
            <p className="chart-note">
              打开次数与工具调用分别统计；后台预加载不计为打开。活跃设备为去重估计，各插件活跃设备数不能直接相加；关闭匿名统计的设备不计入。工具调用按
              Agent
              进入插件执行入口的调用计数，面板内部自动读取不计入。失败包括执行错误、执行期间权限撤销和超时，成功不代表任务最终完成。离线数据按服务端收到批次的
              UTC 日期归档。
            </p>
            {data.firstReportAt && (
              <p className="chart-note">
                插件明细开始采集于 {new Date(data.firstReportAt).toLocaleDateString("zh-CN")}
                ；旧客户端仅上报插件打开总量。
              </p>
            )}
          </>
        )
      )}
    </section>
  );
}
