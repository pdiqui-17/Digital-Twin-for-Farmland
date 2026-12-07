import {
  ArcElement, BarElement, CategoryScale, Chart as ChartJS, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip,
  type ChartData, type ChartOptions,
} from "chart.js";
import { Bar, Doughnut, Line } from "react-chartjs-2";

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, ArcElement, Tooltip, Legend, Filler);
ChartJS.defaults.font.family = "Inter, 'Segoe UI', system-ui, sans-serif";
ChartJS.defaults.font.size = 12;
ChartJS.defaults.color = "#475569";
ChartJS.defaults.borderColor = "#e2e8f0";

const timeTick = (v: string | number) => new Date(Number(v)).toLocaleTimeString("vi-VN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

export interface Series { label: string; color: string; points: { x: number; y: number | null }[]; dashed?: boolean; fill?: boolean; }
/** Đường ngang (ngưỡng). */
export interface HLine { label: string; y: number; color: string; }

/**
 * Biểu đồ đường. `time`: trục x là mốc thời gian (ms); ngược lại là số (vd. giờ trong dự báo).
 * Ngưỡng vẽ thành đường ngang nét đứt.
 */
export function LineChart({ series, hlines = [], time = true, yMin, yMax, yLabel, xLabel, height = 260 }: {
  series: Series[]; hlines?: HLine[]; time?: boolean; yMin?: number; yMax?: number; yLabel?: string; xLabel?: string; height?: number;
}) {
  const xs = series.flatMap((s) => s.points.map((p) => p.x));
  const xMin = xs.length ? Math.min(...xs) : 0, xMax = xs.length ? Math.max(...xs) : 1;
  const data: ChartData<"line", { x: number; y: number | null }[]> = {
    datasets: [
      ...series.map((s) => ({
        label: s.label, data: s.points, borderColor: s.color, backgroundColor: s.fill ? `${s.color}22` : s.color,
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 3, tension: 0.25, borderDash: s.dashed ? [6, 4] : undefined,
        fill: s.fill ? "origin" : false, spanGaps: false,
      })),
      ...hlines.map((h) => ({
        label: h.label, data: [{ x: xMin, y: h.y }, { x: xMax, y: h.y }], borderColor: h.color, borderWidth: 1.5,
        borderDash: [4, 4], pointRadius: 0, fill: false,
      })),
    ],
  };
  const options: ChartOptions<"line"> = {
    responsive: true, maintainAspectRatio: false, animation: false, parsing: false, normalized: true,
    interaction: { mode: "nearest", axis: "x", intersect: false },
    plugins: {
      legend: { position: "bottom", labels: { boxWidth: 12, boxHeight: 2, usePointStyle: false } },
      tooltip: {
        callbacks: {
          title: (items) => (time && items[0] ? timeTick(items[0].parsed.x ?? 0) : items[0] ? `${xLabel ?? ""} ${items[0].parsed.x}` : ""),
          label: (i) => `${i.dataset.label}: ${i.parsed.y == null ? "—" : Number(i.parsed.y).toFixed(1)}`,
        },
      },
    },
    scales: {
      x: {
        type: "linear", min: xs.length ? xMin : undefined, max: xs.length ? xMax : undefined,
        title: xLabel ? { display: true, text: xLabel } : undefined,
        ticks: { maxTicksLimit: 7, callback: time ? (v) => timeTick(v) : undefined },
        grid: { display: false },
      },
      y: { min: yMin, max: yMax, title: yLabel ? { display: true, text: yLabel } : undefined, ticks: { maxTicksLimit: 6 } },
    },
  };
  return <div style={{ height }}><Line data={data} options={options} /></div>;
}

export function BarChart({ labels, datasets, height = 240, horizontal = false, stacked = false, yLabel }: {
  labels: string[]; datasets: { label: string; data: number[]; color: string | string[] }[];
  height?: number; horizontal?: boolean; stacked?: boolean; yLabel?: string;
}) {
  const data: ChartData<"bar"> = {
    labels,
    datasets: datasets.map((d) => ({ label: d.label, data: d.data, backgroundColor: d.color, borderRadius: 4, maxBarThickness: 36 })),
  };
  const valueAxis = { stacked, beginAtZero: true, title: yLabel ? { display: true, text: yLabel } : undefined, ticks: { maxTicksLimit: 6 } };
  const catAxis = { stacked, grid: { display: false } };
  const options: ChartOptions<"bar"> = {
    responsive: true, maintainAspectRatio: false, animation: false, indexAxis: horizontal ? "y" : "x",
    plugins: { legend: { display: datasets.length > 1, position: "bottom", labels: { boxWidth: 12 } } },
    scales: horizontal ? { x: valueAxis, y: catAxis } : { x: catAxis, y: valueAxis },
  };
  return <div style={{ height }}><Bar data={data} options={options} /></div>;
}

export function DonutChart({ labels, data, colors, height = 220 }: { labels: string[]; data: number[]; colors: string[]; height?: number }) {
  return (
    <div style={{ height }}>
      <Doughnut
        data={{ labels, datasets: [{ data, backgroundColor: colors, borderWidth: 2, borderColor: "#fff" }] }}
        options={{ responsive: true, maintainAspectRatio: false, animation: false, cutout: "62%", plugins: { legend: { position: "right", labels: { boxWidth: 12 } } } }}
      />
    </div>
  );
}
