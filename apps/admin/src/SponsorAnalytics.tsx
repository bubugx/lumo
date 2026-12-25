import { useEffect, useRef, useState } from "react";
import { Button, Empty, MessageFeedback } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { Chart } from "./AnalyticsChart";
import { AdminPagination, useListPagination } from "./AdminPagination";
import { LoadingState } from "./LoadingState";
import "./analytics.less";

const sources = { all: "全部来源", desktop: "桌面推荐", web: "官网赞助页" };
const measures = { clicks: "点击次数", visitors: "去重访客估计" };
const periodOptions = [7, 30, 90].map((days) => ({ value: String(days), label: `近 ${days} 天` }));
const sourceOptions = Object.entries(sources).map(([value, label]) => ({ value, label }));
const actionOptions = [
  { value: "all", label: "全部操作" },
  { value: "setup", label: "接入模型" },
  { value: "website", label: "访问网站" },
  { value: "docs", label: "打开文档" },
];
const format = (n: number) => n.toLocaleString("zh-CN");

type Counts = { clicks: number; visitors: number; setup: number; website: number; docs: number };
type Item = Counts & { entryId: number; name: string; source: "desktop" | "web" };
type Analytics = { summary: Counts; daily: (Counts & { day: string })[]; items: Item[] };

export default function SponsorAnalytics({
  request,
  revision,
}: {
  request: (path: string) => Promise<Analytics>;
  revision: number;
}) {
  const [days, setDays] = useState("30");
  const [source, setSource] = useState("all");
  const [action, setAction] = useState("all");
  const [measure, setMeasure] = useState<keyof typeof measures>("clicks");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: Analytics; error?: string }>();
  const requester = useRef(request);
  requester.current = request;
  const scope = `${days}/${source}/${action}`;
  const key = `${scope}/${revision}/${attempt}`;
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ days, source, action });
    requester.current(`/v1/admin/analytics/sponsors?${params}`).then(
      (data) => {
        if (active) setResult({ key, data });
      },
      (error: Error) => {
        if (active) setResult({ key, error: error.message });
      },
    );
    return () => {
      active = false;
    };
  }, [days, source, action, key]);

  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  const { items, pagination } = useListPagination(data?.items ?? [], scope);
  const summary = data?.summary;
  const trendLabel = `近 ${days} 天${measures[measure]}每日趋势`;

  return (
    <section className="card" aria-labelledby="sponsor-analytics-title" aria-busy={!current}>
      <header className="analytics-heading">
        <h2 id="sponsor-analytics-title">赞助点击统计</h2>
        <div className="sponsor-analytics-filters">
          <Select label="统计时间" value={days} options={periodOptions} onValueChange={setDays} />
          <Select
            label="点击来源"
            value={source}
            options={sourceOptions}
            onValueChange={setSource}
          />
          <Select
            label="点击操作"
            value={action}
            options={actionOptions}
            onValueChange={setAction}
          />
        </div>
      </header>
      {!current && <LoadingState label="正在读取赞助点击数据…" />}
      {current?.error && (
        <div>
          <MessageFeedback>{current.error}</MessageFeedback>
          <Button onClick={() => setAttempt((n) => n + 1)}>重试</Button>
        </div>
      )}
      {data && summary && (
        <>
          <div className="plugin-usage-metrics" aria-label="赞助点击概览">
            <article>
              <span>总点击次数</span>
              <strong>{format(summary.clicks)}</strong>
            </article>
            <article>
              <span>去重访客估计</span>
              <strong>约 {format(summary.visitors)}</strong>
              <small>按桌面安装或浏览器在所选时段内去重</small>
            </article>
            <article>
              <span>接入点击</span>
              <strong>{format(summary.setup)}</strong>
              <small>打开模型配置</small>
            </article>
            <article>
              <span>外链点击</span>
              <strong>{format(summary.website + summary.docs)}</strong>
              <small>
                网站 {format(summary.website)} · 文档 {format(summary.docs)}
              </small>
            </article>
          </div>
          {summary.clicks ? (
            <>
              <div className="plugin-trend-heading">
                <h3>每日趋势 · UTC</h3>
                <div className="segmented chart-metrics" role="group" aria-label="赞助趋势指标">
                  {(Object.entries(measures) as [keyof typeof measures, string][]).map(
                    ([value, label]) => (
                      <Button
                        key={value}
                        aria-pressed={measure === value}
                        onClick={() => setMeasure(value)}
                      >
                        {label}
                      </Button>
                    ),
                  )}
                </div>
              </div>
              <div className="trend-plot">
                <Chart
                  label={trendLabel}
                  option={{
                    aria: { enabled: true, label: { description: trendLabel } },
                    color: [measure === "clicks" ? "#7769b2" : "#257b71"],
                    grid: { left: 10, right: 16, top: 18, bottom: 8, containLabel: true },
                    tooltip: { trigger: "axis", renderMode: "richText" },
                    xAxis: {
                      type: "category",
                      boundaryGap: false,
                      data: data.daily.map((day) => day.day),
                      axisLabel: { formatter: (day: string) => day.slice(5), hideOverlap: true },
                    },
                    yAxis: { type: "value", minInterval: 1 },
                    series: [
                      {
                        type: "line",
                        name: measures[measure],
                        data: data.daily.map((day) => day[measure]),
                        showSymbol: Number(days) <= 7,
                        areaStyle: { opacity: 0.08 },
                      },
                    ],
                  }}
                />
              </div>
              <h3 className="plugin-ranking-title">条目明细</h3>
              <div className="table-scroll sponsor-analytics-table">
                <table role="table" aria-label="赞助点击条目明细">
                  <thead>
                    <tr role="row">
                      {["名称", "来源", "点击次数", "去重访客估计", "接入", "网站", "文档"].map(
                        (label) => (
                          <th role="columnheader" scope="col" key={label}>
                            {label}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => (
                      <tr role="row" key={`${row.source}/${row.entryId}`}>
                        <th role="rowheader" scope="row">
                          {row.name}
                        </th>
                        <td role="cell">{sources[row.source]}</td>
                        <td role="cell" data-label="点击次数">
                          {format(row.clicks)}
                        </td>
                        <td role="cell" data-label="去重访客估计">
                          约 {format(row.visitors)}
                        </td>
                        <td role="cell" data-label="接入">
                          {format(row.setup)}
                        </td>
                        <td role="cell" data-label="网站">
                          {format(row.website)}
                        </td>
                        <td role="cell" data-label="文档">
                          {format(row.docs)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <AdminPagination {...pagination} label="赞助点击明细分页" />
            </>
          ) : (
            <Empty size="compact" title="所选范围内暂无赞助点击记录" />
          )}
        </>
      )}
    </section>
  );
}
