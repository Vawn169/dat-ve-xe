import { Empty } from 'antd';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// Biểu đồ và ô số liệu dùng chung cho trang quản trị

const short = (n: number, digits: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: digits });
export const shortMoney = (n: number) => (n >= 1e9 ? `${short(n / 1e9, 1)} tỷ` : n >= 1e6 ? `${short(n / 1e6, 1)} tr` : n >= 1e3 ? `${short(n / 1e3, 0)}k` : String(n));

/** So với kỳ trước: có dấu và chữ, không chỉ dựa vào màu */
export function Delta({ now, before, label, unit = '%' }: { now: number; before: number; label: string; unit?: '%' | 'điểm' }) {
  const diff = now - before;
  if (!diff) return <>Bằng {label}</>;
  if (unit === '%' && !before) return <>Chưa có số liệu {label}</>;
  const value = unit === '%' ? (Math.abs(diff) / before) * 100 : Math.abs(diff);
  return (
    <span className={`delta ${diff > 0 ? 'up' : 'down'}`}>
      {diff > 0 ? '▲' : '▼'} {value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}
      {unit === '%' ? '%' : ' điểm %'} so với {label}
    </span>
  );
}

export interface HBarRow {
  key: string;
  label: string;
  value: number;
  text: string;
  tip?: string;
}

/** Thanh ngang một màu. max: mốc đầy thanh (mặc định là giá trị lớn nhất); có max thì vẽ kiểu thước đo */
export function HBars({ rows, max, empty = 'Chưa có số liệu' }: { rows: HBarRow[]; max?: number; empty?: string }) {
  if (!rows.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />;
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.key} className="hbar" title={r.tip ?? `${r.label}: ${r.text}`}>
          <span className="hbar-label">{r.label}</span>
          <span className={`hbar-track ${max ? 'meter' : ''}`}>{r.value > 0 && <span className="hbar-fill" style={{ width: `${Math.min(100, (r.value / top) * 100)}%` }} />}</span>
          <span className="hbar-value">{r.text}</span>
        </div>
      ))}
    </div>
  );
}

export function Kpi({ label, value, note, icon, tone }: { label: string; value: string; note?: ReactNode; icon?: ReactNode; tone?: string }) {
  return (
    <div className={`kpi ${tone ?? ''}`}>
      {icon && <i className="kpi-icon">{icon}</i>}
      <span>{label}</span>
      <b>{value}</b>
      {note && <small>{note}</small>}
    </div>
  );
}

/** Cột dọc một màu, có trục số và chú thích khi rê chuột */
export function BarChart({ rows, label = 'Biểu đồ doanh thu theo ngày' }: { rows: { key: string; label: string; value: number; tip: string }[]; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  // Vẽ theo đúng bề ngang đang có (không phóng to/thu nhỏ) để chữ trên trục luôn giữ cỡ
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => el.clientWidth && setWidth(el.clientWidth);
    measure();
    const ob = new ResizeObserver(measure);
    ob.observe(el);
    return () => ob.disconnect();
  }, []);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const H = 220;
  const padL = 48;
  const W = Math.max(width, padL + rows.length * 7); // quá nhiều ngày thì cuộn ngang, cột không đè nhau
  const padB = 24;
  const bw = (W - padL) / Math.max(rows.length, 1);
  const barW = Math.max(4, Math.min(28, bw - 2));
  const padT = 12;
  const y = (v: number) => padT + (H - padB - padT) * (1 - v / top);
  const showEvery = Math.max(1, Math.ceil(rows.length / Math.min(15, Math.floor((W - padL) / 48))));
  return (
    <div className="bar-chart" ref={box}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="grid" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="axis">
              {shortMoney(t)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const x = padL + i * bw + (bw - barW) / 2;
          const h = (H - padB) - y(r.value);
          return (
            <g key={r.key} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + i * bw} y={0} width={bw} height={H - padB} fill="transparent" />
              {r.value > 0 && <path d={roundTop(x, y(r.value), barW, h, Math.min(4, barW / 2, h))} className={`bar ${hover === i ? 'on' : ''}`} />}
              {i % showEvery === 0 && (
                <text x={x + barW / 2} y={H - 6} textAnchor="middle" className="axis">
                  {r.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(padL + hover * bw + bw / 2, 110), W - 110) }}>
          {rows[hover].tip}
        </div>
      )}
    </div>
  );
}

function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Cột bo tròn 4px ở đầu, đáy vuông nằm trên trục */
function roundTop(x: number, y: number, w: number, h: number, r: number) {
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}
