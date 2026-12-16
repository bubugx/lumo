import { Button } from "@lumo/ui";
import { ChartPie, Table2 } from "lucide-react";
import { Chart } from "./AnalyticsChart";

export const distributionColors = [
  "#7769b2",
  "#527d6d",
  "#b28446",
  "#6184a5",
  "#9d758b",
  "#4f9295",
  "#b86c65",
  "#8d8d4b",
  "#6373ad",
  "#a469a0",
  "#6f9270",
  "#ae7957",
];

export type DistributionView = "chart" | "table";
export type DistributionItem = { id?: string; name: string; value: number; color: string };

export function DistributionToggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: DistributionView;
  onChange: (value: DistributionView) => void;
}) {
  return (
    <div className="segmented distribution-toggle" role="group" aria-label={`${label}展示方式`}>
      <Button aria-pressed={value === "chart"} onClick={() => onChange("chart")}>
        <ChartPie size={14} aria-hidden="true" /> 图表
      </Button>
      <Button aria-pressed={value === "table"} onClick={() => onChange("table")}>
        <Table2 size={14} aria-hidden="true" /> 表格
      </Button>
    </div>
  );
}

const number = (value: number) => value.toLocaleString("zh-CN");

export function Donut({
  data,
  label,
  value,
  caption,
  onSelect,
  selectedId,
}: {
  data: DistributionItem[];
  label: string;
  value: string;
  caption: string;
  onSelect?: (id: string) => void;
  selectedId?: string;
}) {
  const total = data.reduce((n, item) => n + item.value, 0);
  const slices = data.filter((item) => item.value > 0);
  return (
    <div className="donut-layout">
      <div className="donut-visual">
        <Chart
          label={label}
          option={{
            tooltip: {
              trigger: "item",
              renderMode: "richText",
              formatter: "{b}：{c}（{d}%）",
            },
            series: [
              {
                type: "pie",
                radius: ["68%", "85%"],
                center: ["50%", "50%"],
                label: { show: false },
                emphasis: { scale: false },
                data: total
                  ? slices.map((item) => ({ ...item, itemStyle: { color: item.color } }))
                  : [
                      {
                        value: 1,
                        name: "暂无数据",
                        itemStyle: { color: "#eceef1" },
                        tooltip: { show: false },
                      },
                    ],
              },
            ],
          }}
        />
        <div className="donut-center" aria-hidden="true">
          <strong title={value}>{value}</strong>
          <span>{caption}</span>
        </div>
      </div>
      <ul className="chart-legend" aria-label={label}>
        {data.map((item) => {
          const content = (
            <>
              <span className="legend-dot" style={{ background: item.color }} />
              <span className="legend-name" title={item.name}>
                {item.name}
              </span>
              <strong>{number(item.value)}</strong>
              <small>{total ? `${((item.value / total) * 100).toFixed(1)}%` : "—"}</small>
            </>
          );
          return (
            <li key={item.id || item.name}>
              {onSelect ? (
                <Button
                  className="legend-select"
                  aria-label={`分析 ${item.name}`}
                  aria-pressed={item.id === selectedId}
                  onClick={() => onSelect(item.id)}
                >
                  {content}
                </Button>
              ) : (
                content
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
