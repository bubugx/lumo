import { useMemo, useState } from "react";
import { Button, Empty, Slider } from "@lumo/ui";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import type { EChartsCoreOption } from "echarts/core";
import { Chart } from "./AnalyticsChart";
import {
  Donut,
  DistributionToggle,
  distributionColors,
  type DistributionView,
} from "./AnalyticsDistribution";
import { PluginAnalytics } from "./PluginAnalytics";
import { ShareAnalytics } from "./ShareAnalytics";
import { AdminPagination, DEFAULT_PAGE_SIZE, useListPagination } from "./AdminPagination";
import "./analytics.less";

const platforms = {
  all: "全部平台",
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  ios: "iOS",
  android: "Android",
};
const metrics = {
  active_users: "活跃用户",
  active_installations: "活跃安装量",
  launch: "应用启动",
  task_completed: "任务完成",
  task_failed: "任务失败",
  agent_codex: "Codex 执行",
  agent_claude: "Claude 执行",
  agent_cursor: "Cursor 执行",
  agent_codebuddy: "CodeBuddy 执行",
  agent_gemini: "Gemini 执行",
  agent_opencode: "OpenCode 执行",
  agent_other: "其他 Agent 执行",
};
const features = {
  feature_task: "普通任务",
  feature_team: "团队任务",
  feature_schedule: "定时任务",
  feature_plugin: "插件打开",
  feature_knowledge: "知识库检索",
};
const colors = distributionColors;
const sum = (rows, metric) =>
  (rows || []).reduce((n, row) => n + (row.metric === metric ? row.value : 0), 0);
const number = (value) => value.toLocaleString("zh-CN");
const time = (value) =>
  new Date(value).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export default function Analytics({
  stats,
  days,
  platform,
  busy,
  setDays,
  setPlatform,
  pending,
  onReview,
  request,
}) {
  const [metric, setMetric] = useState("active_users");
  const [selectedDay, setSelectedDay] = useState("");
  const [agentView, setAgentView] = useState<DistributionView>("chart");
  const daily = useMemo(
    () =>
      Array.from({ length: stats.range.days }, (_, i) => {
        const day = new Date(Date.parse(stats.range.since) + i * 86400000)
          .toISOString()
          .slice(0, 10);
        return {
          day,
          value:
            metric === "active_users"
              ? stats.dailyActiveUsers?.find((row) => row.day === day)?.value || 0
              : sum(
                  stats.days.filter((row) => row.day === day),
                  metric,
                ),
        };
      }),
    [stats, metric],
  );
  const selectedIndex = daily.findIndex((row) => row.day === selectedDay);
  const selected = selectedIndex >= 0 ? selectedIndex : Math.max(0, daily.length - 1);
  const trendOption = useMemo<EChartsCoreOption>(
    () => ({
      color: [colors[0]],
      grid: { left: 10, right: 16, top: 18, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis",
        renderMode: "richText",
        valueFormatter: (value) =>
          metric === "active_users" ? `约 ${number(value)} 人` : number(value),
      },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: daily.map((row) => row.day),
        axisLabel: { formatter: (day) => day.slice(5), hideOverlap: true, fontSize: 11 },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#e8e8e8" } },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: { fontSize: 11 },
        splitLine: { lineStyle: { color: "#eeeeee", type: "dashed" } },
      },
      series: [
        {
          type: "line",
          name: metrics[metric],
          data: daily.map((row) => row.value),
          smooth: 0.2,
          showSymbol: daily.length <= 7,
          symbolSize: 6,
          lineStyle: { width: 2.5 },
          areaStyle: { color: "#7769b2", opacity: 0.07 },
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            lineStyle: { color: colors[0], width: 1.5, type: "dashed" },
            data: daily[selected] ? [{ xAxis: daily[selected].day }] : [],
          },
          markPoint: {
            silent: true,
            symbol: "circle",
            symbolSize: 9,
            itemStyle: { color: colors[0], borderColor: "#fff", borderWidth: 2 },
            label: {
              show: true,
              position:
                selected < daily.length * 0.15
                  ? "right"
                  : selected > daily.length * 0.85
                    ? "left"
                    : "top",
              formatter: (point) =>
                `${point.name} · ${metric === "active_users" ? "约 " : ""}${number(point.value)}${metric === "active_users" ? " 人" : ""}`,
              color: "#54487f",
              backgroundColor: "#fff",
              borderRadius: 4,
              padding: [4, 6],
            },
            data: daily[selected]
              ? [
                  {
                    name: daily[selected].day.slice(5),
                    value: daily[selected].value,
                    coord: [daily[selected].day, daily[selected].value],
                  },
                ]
              : [],
          },
        },
      ],
    }),
    [daily, metric, selected],
  );
  const completed = sum(stats.days, "task_completed"),
    failed = sum(stats.days, "task_failed"),
    tasks = completed + failed;
  const rate = tasks ? `${((completed / tasks) * 100).toFixed(1)}%` : "—";
  const actualDays = stats.range.days;
  const actualPlatform = platforms[stats.range.platform];
  const cards = [
    [
      `近 ${actualDays} 天活跃用户估计`,
      stats.activeInstallations ? `约 ${number(stats.activeInstallations)} 人` : "0 人",
      "按匿名设备去重估算，非实名人数",
    ],
    ["累计安装估计", number(stats.estimatedInstallations || 0), "全部平台 · 约 1.6% 标准误差"],
    ["应用启动", number(sum(stats.days, "launch")), "所选范围内累计启动次数"],
    ["已完成任务", number(completed), `失败 ${number(failed)} 次 · 按 Agent 执行计数`],
    ["任务成功率", rate, tasks ? "完成 /（完成 + 失败）" : "尚无任务上报"],
  ];
  const featureData = Object.entries(features).map(([key, name]) => ({
    key,
    name,
    value: sum(stats.days, key),
  }));
  const featureTotal = featureData.reduce((n, row) => n + row.value, 0);
  const platformData = Object.entries(platforms)
    .filter(([id]) => id !== "all")
    .map(([id, name], i) => ({
      id,
      name,
      value: sum(
        stats.platforms.filter((row) => row.platform === id),
        "active_installations",
      ),
      color: colors[i],
    }));
  const agentData = Object.entries(metrics)
    .filter(([key]) => key.startsWith("agent_"))
    .map(([id, name], index) => ({
      id,
      name: name.replace(/ 执行$/, ""),
      value: sum(stats.days, id),
      color: distributionColors[index],
    }))
    .sort((a, b) => b.value - a.value);
  const agentTotal = agentData.reduce((n, row) => n + row.value, 0);
  const rangeKey = `${days}/${platform}`;
  const dailyPages = useListPagination(daily, `${rangeKey}/${metric}`);
  const agentPages = useListPagination(agentData, rangeKey);
  const reportedVersions: { version: string; activeInstallations: number }[] =
    stats.clientVersions?.rows ?? [];
  const unreportedVersions = stats.clientVersions?.unreported ?? 0;
  const versionPages = useListPagination(reportedVersions, rangeKey);

  return (
    <div className="analytics-content" aria-busy={busy}>
      <div className="analytics-filters">
        <div className="segmented" role="group" aria-label="统计时间范围">
          {[7, 30, 90].map((n) => (
            <Button key={n} disabled={busy} aria-pressed={days === n} onClick={() => setDays(n)}>
              近 {n} 天
            </Button>
          ))}
        </div>
        <div className="platform-filters" role="group" aria-label="筛选统计平台">
          {Object.entries(platforms).map(([id, label]) => (
            <Button
              key={id}
              disabled={busy}
              aria-pressed={platform === id}
              onClick={() => setPlatform(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      {!stats.days.length && (
        <div className="analytics-notice" role="status">
          <strong>当前范围尚未收到匿名统计</strong>
          <p>
            新版客户端默认开启匿名统计；用户可在设置中关闭。旧版需在「设置 → 移动连接 →
            匿名使用统计」开启。关闭统计的设备不会计入。
          </p>
        </div>
      )}
      <section className="metric-grid" aria-label="使用统计">
        {cards.map(([title, value, caption]) => (
          <article className="card" key={title}>
            <span>{title}</span>
            <strong>{value}</strong>
            <small>{caption}</small>
          </article>
        ))}
      </section>
      <div className="analytics-primary-grid">
        <section className="card trend-card">
          <header className="analytics-heading">
            <h2>使用趋势</h2>
            <span>{actualPlatform} · UTC</span>
          </header>
          <div className="segmented chart-metrics" role="group" aria-label="趋势指标">
            {Object.entries(metrics).map(([id, label]) => (
              <Button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
                {label}
              </Button>
            ))}
          </div>
          <div className="trend-plot">
            <Chart
              label={`${metrics[metric]}，近 ${actualDays} 天每日趋势`}
              onSelect={(i) => setSelectedDay(daily[i]?.day || "")}
              option={trendOption}
            />
          </div>
          <div className="chart-inspector">
            <p className="chart-reading" role="status">
              {daily[selected]?.day}（UTC） · {metrics[metric]}：
              {number(daily[selected]?.value || 0)}
              {metric === "active_users" && " 人（估计）"}
            </p>
            <Slider
              aria-label="选择趋势日期"
              aria-valuetext={daily[selected]?.day}
              min={0}
              max={Math.max(1, daily.length - 1)}
              value={selected}
              onChange={(event) => setSelectedDay(daily[Number(event.target.value)]?.day || "")}
            />
          </div>
          {metric === "active_users" && (
            <p className="chart-note">每日按匿名设备去重估算；同一用户可能在不同日期重复活跃。</p>
          )}
          <details className="daily-data">
            <summary>查看每日数值</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>日期（UTC）</th>
                    <th>{metrics[metric]}</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyPages.items.map((row) => (
                    <tr key={row.day}>
                      <td>{row.day}</td>
                      <td>{number(row.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AdminPagination {...dailyPages.pagination} label="每日概览分页" />
          </details>
        </section>
        <section className="card task-card">
          <header className="analytics-heading">
            <h2>任务完成情况</h2>
            <span>近 {actualDays} 天</span>
          </header>
          <Donut
            label="任务完成与失败分布"
            value={rate}
            caption="成功率"
            data={[
              { name: "已完成", value: completed, color: colors[1] },
              { name: "失败", value: failed, color: "#b86c65" },
            ]}
          />
          <p className="chart-note">共 {number(tasks)} 次 Agent 执行；取消和审批等待不计入。</p>
        </section>
      </div>
      <section className="card client-version-card" aria-labelledby="client-version-title">
        <header className="analytics-heading">
          <h2 id="client-version-title">客户端版本分布</h2>
          <span>
            {actualPlatform} · 近 {actualDays} 天
          </span>
        </header>
        {reportedVersions.length || unreportedVersions ? (
          <>
            <div className="table-scroll">
              <table className="client-version-table" aria-labelledby="client-version-title">
                <thead>
                  <tr>
                    <th scope="col">版本</th>
                    <th scope="col">活跃设备估计</th>
                    <th scope="col">占活跃设备比例</th>
                  </tr>
                </thead>
                <tbody>
                  {versionPages.items.map(({ version, activeInstallations }) => {
                    const percent = (activeInstallations / stats.activeInstallations) * 100;
                    return (
                      <tr key={version}>
                        <th scope="row">{version}</th>
                        <td>{number(activeInstallations)}</td>
                        <td>
                          <div className="client-version-share">
                            <span className="client-version-track" aria-hidden="true">
                              <span style={{ width: `${percent}%` }} />
                            </span>
                            <span>{percent.toFixed(1)}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {!!unreportedVersions && (
                  <tfoot>
                    <tr>
                      <th scope="row">未归入版本</th>
                      <td>{number(unreportedVersions)}</td>
                      <td>
                        {((unreportedVersions / stats.activeInstallations) * 100).toFixed(1)}%
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {reportedVersions.length > DEFAULT_PAGE_SIZE && (
              <AdminPagination {...versionPages.pagination} label="客户端版本分页" />
            )}
            <p className="chart-note">
              同一设备在所选时间内使用多个版本时，会计入各版本，比例之和可能超过 100%。
            </p>
          </>
        ) : (
          <Empty size="compact" title="尚无客户端版本数据" />
        )}
      </section>
      <div className="analytics-secondary-grid">
        <section className="card feature-card">
          <header className="analytics-heading">
            <h2>功能使用</h2>
            <span>
              {actualPlatform} · 近 {actualDays} 天
            </span>
          </header>
          {featureTotal ? (
            <>
              <div className="feature-plot">
                <Chart
                  label="五类功能使用次数"
                  option={{
                    grid: { left: 0, right: 40, top: 8, bottom: 0, containLabel: true },
                    xAxis: { type: "value", show: false },
                    yAxis: {
                      type: "category",
                      inverse: true,
                      data: featureData.map((row) => row.name),
                      axisLine: { show: false },
                      axisTick: { show: false },
                      axisLabel: { color: "#606060", fontSize: 12 },
                    },
                    series: [
                      {
                        type: "bar",
                        barWidth: 12,
                        data: featureData.map((row, i) => ({
                          value: row.value,
                          itemStyle: { color: colors[i], borderRadius: [0, 3, 3, 0] },
                        })),
                        label: { show: true, position: "right", color: "#606060" },
                      },
                    ],
                  }}
                />
              </div>
              <details className="daily-data">
                <summary>查看功能数值与统计口径</summary>
                <table>
                  <thead>
                    <tr>
                      <th>功能</th>
                      <th>使用次数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {featureData.map((row) => (
                      <tr key={row.key}>
                        <td>{row.name}</td>
                        <td>{number(row.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="chart-note">
                  任务按已接收请求计数，队列实际执行时不重复计数；团队补充引导不计入新任务。插件按打开计数，知识库按每次检索计数。
                </p>
              </details>
            </>
          ) : (
            <Empty
              size="compact"
              title="尚无功能使用数据"
              description="支持功能统计的客户端上报后，将显示五类功能的使用次数。"
            />
          )}
        </section>
        <section className="card platform-card">
          <header className="analytics-heading">
            <h2>平台分布</h2>
            <span>近 {actualDays} 天 · 全部平台</span>
          </header>
          <Donut
            label="各平台活跃安装日分布"
            value={number(platformData.reduce((n, row) => n + row.value, 0))}
            caption="活跃安装日"
            data={platformData}
          />
          <p className="chart-note">活跃安装日为每日活跃设备数之和，同一设备跨天会重复计数。</p>
          <details className="daily-data">
            <summary>查看平台明细</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>平台</th>
                    <th>活跃安装日</th>
                    <th>启动次数</th>
                    <th>任务完成</th>
                    <th>任务失败</th>
                  </tr>
                </thead>
                <tbody>
                  {platformData.map((item) => (
                    <tr key={item.id}>
                      <td>{item.name}</td>
                      {["active_installations", "launch", "task_completed", "task_failed"].map(
                        (key) => (
                          <td key={key}>
                            {number(
                              sum(
                                stats.platforms.filter((row) => row.platform === item.id),
                                key,
                              ),
                            )}
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
      </div>
      <section className="card agent-distribution" aria-labelledby="agent-distribution-title">
        <header className="analytics-heading">
          <h2 id="agent-distribution-title">Agent 使用分布</h2>
          <DistributionToggle label="Agent 使用分布" value={agentView} onChange={setAgentView} />
        </header>
        {agentView === "table" ? (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Agent 使用明细">
            <table aria-label="Agent 使用明细">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>执行次数</th>
                  <th>执行占比</th>
                </tr>
              </thead>
              <tbody>
                {agentPages.items.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>{number(row.value)}</td>
                    <td>{agentTotal ? `${((row.value / agentTotal) * 100).toFixed(1)}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : agentTotal ? (
          <Donut
            label="各 Agent 执行次数分布"
            value={number(agentTotal)}
            caption="执行次数"
            data={agentData}
          />
        ) : (
          <Empty
            size="compact"
            title="当前范围尚无 Agent 使用数据"
            description="支持 Agent 分类统计的客户端上报后，将显示各执行器的使用占比。"
          />
        )}
        {agentView === "table" && (
          <AdminPagination {...agentPages.pagination} label="Agent 明细分页" />
        )}
        <p className="chart-note">
          {actualPlatform} · 近 {actualDays} 天 · 按 Agent 执行次数统计，共 {number(agentTotal)}{" "}
          次。 关闭匿名统计的设备不计入；此处展示使用次数，不代表活跃用户数或任务成功率。
        </p>
      </section>
      <PluginAnalytics request={request} days={days} platform={platform} revision={stats} />
      <ShareAnalytics request={request} days={days} revision={stats} />
      <section className="card pending-summary">
        <div>
          <h2>插件与发布者</h2>
          <p>
            {stats.plugins || 0} 个插件 · {stats.publishers || 0} 个发布者账户 · {pending}{" "}
            个版本待审核
          </p>
        </div>
        <Button className="button" onClick={onReview}>
          查看审核队列 <ArrowUpRight size={14} />
        </Button>
      </section>
      <footer className="analytics-footer">
        <span className="analytics-received">
          {stats.lastReportAt ? `最近收到上报：${time(stats.lastReportAt)}` : "尚未收到上报"}
        </span>
        <details className="storage-details">
          <summary>
            <ShieldCheck size={14} />
            数据与保留
          </summary>
          <p>
            用户量按匿名设备去重估算，以一人主要使用一台设备为假设；多设备或重装可能高估，关闭统计会漏计。活跃包含启动或在线上报，并非发起过任务的人数。
          </p>
          <p>
            聊天、项目、文件和模型配置保留在用户设备。统计只保存数值聚合及固定 4 KB
            基数草图，不保存原始标识与事件。插件统计额外保存插件标识及每日计数，不包含工具参数或结果。
          </p>
          <p>
            每日聚合 {stats.retention?.aggregates || 400} 天 · 操作记录{" "}
            {stats.retention?.audit || 90} 天 · 数据库{" "}
            {((stats.databaseBytes || 0) / 1024 / 1024).toFixed(2)} MB
          </p>
        </details>
      </footer>
    </div>
  );
}
