import { useEffect, useRef } from "react";
import { init, use, type EChartsCoreOption } from "echarts/core";
import { LineChart, PieChart, BarChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  AriaComponent,
  MarkLineComponent,
  MarkPointComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

use([
  LineChart,
  PieChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  AriaComponent,
  MarkLineComponent,
  MarkPointComponent,
  SVGRenderer,
]);

export function Chart({
  option,
  label,
  onSelect = undefined,
}: {
  option: EChartsCoreOption;
  label: string;
  onSelect?: (index: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<ReturnType<typeof init>>(null);
  const selection = useRef(onSelect);
  selection.current = onSelect;
  useEffect(() => {
    const chart = init(element.current, undefined, { renderer: "svg" });
    instance.current = chart;
    const select = (event) => {
      if (typeof event.dataIndex === "number") selection.current?.(event.dataIndex);
    };
    chart.on("mouseover", select);
    chart.on("click", select);
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    instance.current?.setOption(
      {
        animation: false,
        textStyle: {
          fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, PingFang SC, sans-serif",
          color: "#747474",
        },
        aria: { enabled: true },
        ...option,
      },
      { notMerge: true },
    );
  }, [option]);
  return <div className="analytics-chart" ref={element} role="img" aria-label={label} />;
}
