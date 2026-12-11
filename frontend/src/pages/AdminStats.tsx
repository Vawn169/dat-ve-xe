import { CarOutlined, DollarOutlined, DownloadOutlined, PercentageOutlined, PieChartOutlined, RollbackOutlined, TagsOutlined } from '@ant-design/icons';
import { Alert, DatePicker, Segmented, Skeleton, Table } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { api, download } from '../api';
import { BarChart, Delta, HBars, Kpi, shortMoney } from '../components/charts';
import { PROVIDER, addDays, fmtDateTime, fmtDay, fmtTime, money, vnToday } from '../format';
import { message } from '../notify';
import { errMsg } from './Admin';

interface Totals {
  trips: number;
  revenue: number;
  discount: number;
  bookings: number;
  tickets: number;
  occupancy: number;
  cancelled: number;
  /** Đã hoàn xong cho khách */
  refunded: number;
  /** Còn nợ khách: phải hoàn nhưng chưa trả xong */
  owed: number;
  cancelRate: number;
}
interface Group {
  name: string;
  revenue: number;
  bookings: number;
  tickets: number;
}
interface Stats extends Totals {
  from: string;
  to: string;
  previous: (Totals & { from: string; to: string }) | null;
  byDay: { day: string; revenue: number; bookings: number }[];
  byRoute: { route: string; revenue: number; bookings: number; tickets: number }[];
  byOperator: Group[];
  byProvider: Group[];
  byChannel: Group[];
  tripRows: { id: number; departAt: string; route: string; busType: string; status: string; sold: number; total: number; occupancy: number; revenue: number; owed: number }[];
}

const CHANNEL: Record<string, string> = { WEB: 'Website', APP: 'Ứng dụng', COUNTER: 'Tại quầy' };
const dmy = (ymd: string) => ymd.split('-').reverse().join('/');

/** F30: thống kê theo ngày khởi hành */
export function StatsPanel() {
  const today = vnToday();
  const presets: { label: string; value: [string, string] }[] = [
    { label: 'Hôm nay', value: [today, today] },
    { label: '7 ngày qua', value: [addDays(today, -6), today] },
    { label: '30 ngày qua', value: [addDays(today, -29), today] },
    { label: 'Tháng này', value: [`${today.slice(0, 7)}-01`, today] },
    { label: '7 ngày tới', value: [addDays(today, 1), addDays(today, 7)] },
  ];
  const [range, setRange] = useState<[string, string]>(presets[2].value);
  const [s, setS] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'chart' | 'table'>('chart');
  useEffect(() => {
    let live = true; // đổi ngày liên tục: chỉ nhận kết quả của khoảng ngày đang chọn
    setS(null);
    setErr(null);
    api<Stats>(`/admin/stats?from=${range[0]}&to=${range[1]}`)
      .then((r) => live && setS(r))
      .catch((e) => live && setErr(errMsg(e, 'Không tải được thống kê')));
    return () => {
      live = false;
    };
  }, [range]);

  // Đủ mọi ngày trong khoảng, ngày không có doanh thu = 0
  const days = useMemo(() => {
    if (!s) return [];
    const map = new Map(s.byDay.map((d) => [d.day, d]));
    const out: { day: string; revenue: number; bookings: number }[] = [];
    for (let d = s.from; d <= s.to; d = addDays(d, 1)) out.push(map.get(d) ?? { day: d, revenue: 0, bookings: 0 });
    return out;
  }, [s]);

  const share = (v: number) => (s?.revenue ? `${((v / s.revenue) * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%` : '0%');
  const bars = (rows: Group[], label: Record<string, string> = {}) =>
    rows.map((r) => ({ key: r.name, label: label[r.name] ?? r.name, value: r.revenue, text: shortMoney(r.revenue), tip: `${label[r.name] ?? r.name}: ${money(r.revenue)} (${share(r.revenue)}) · ${r.bookings} đơn · ${r.tickets} vé` }));
  const groups: [string, string, Group[], Record<string, string>][] = s
    ? [
        ['Theo tuyến', 'Tuyến', s.byRoute.map((r) => ({ ...r, name: r.route })), {}],
        ['Theo nhà xe', 'Nhà xe', s.byOperator, {}],
        ['Theo phương thức thanh toán', 'Phương thức', s.byProvider, PROVIDER],
        ['Theo kênh bán', 'Kênh bán', s.byChannel, CHANNEL],
      ]
    : [];
  const p = s?.previous;

  return (
    <div>
      <div className="toolbar">
        <DatePicker.RangePicker
          id="stats-range"
          allowClear={false}
          format="DD/MM/YYYY"
          value={[dayjs(range[0]), dayjs(range[1])]}
          onChange={(v) => v?.[0] && v[1] && setRange([v[0].format('YYYY-MM-DD'), v[1].format('YYYY-MM-DD')])}
        />
        <div className="chips">
          {presets.map((x) => (
            <button key={x.label} className={x.value.join() === range.join() ? 'on' : ''} aria-pressed={x.value.join() === range.join()} onClick={() => setRange(x.value)}>
              {x.label}
            </button>
          ))}
        </div>
        <Segmented value={view} onChange={(v) => setView(v as typeof view)} options={[{ value: 'chart', label: 'Biểu đồ' }, { value: 'table', label: 'Bảng số liệu' }]} />
        <button className="btn-outline" onClick={() => download(`/admin/stats/export?from=${range[0]}&to=${range[1]}`, `thong-ke-${range[0]}_${range[1]}.xlsx`).catch((e) => message.error(errMsg(e, 'Không xuất được')))}>
          <DownloadOutlined /> Xuất Excel
        </button>
      </div>
      <p className="hint">
        Tính theo ngày khởi hành của chuyến. Doanh thu = tiền đã nhận − tiền đã hoàn xong (gồm phí hủy nhà xe giữ lại; giống Tổng quan và Lời/lỗ).{' '}
        {p ? `So với kỳ trước: ${dmy(p.from)} – ${dmy(p.to)}.` : s ? 'Khoảng ngày này chưa kết thúc nên không so sánh với kỳ trước.' : ''} Dữ liệu là dữ liệu mẫu.
      </p>
      {err && <Alert type="error" showIcon message={err} />}
      {!s && !err && <Skeleton active />}
      {s && (
        <>
          <div className="kpis kpis-3">
            <Kpi icon={<DollarOutlined />} tone="green" label="Doanh thu" value={money(s.revenue)} note={p && <Delta now={s.revenue} before={p.revenue} label="kỳ trước" />} />
            <Kpi icon={<TagsOutlined />} tone="blue" label="Vé đã bán" value={s.tickets.toLocaleString('vi-VN')} note={p ? <Delta now={s.tickets} before={p.tickets} label="kỳ trước" /> : `${s.bookings} đơn`} />
            <Kpi icon={<PieChartOutlined />} tone="amber" label="Lấp đầy trung bình" value={`${s.occupancy.toLocaleString('vi-VN')}%`} note={p && !p.trips ? 'Kỳ trước không có chuyến' : p ? <Delta now={s.occupancy} before={p.occupancy} label="kỳ trước" unit="điểm" /> : `${s.trips} chuyến`} />
            <Kpi icon={<CarOutlined />} tone="blue" label="Số chuyến" value={s.trips.toLocaleString('vi-VN')} note={`${s.bookings} đơn đã thanh toán`} />
            <Kpi icon={<PercentageOutlined />} tone="amber" label="Đã giảm giá" value={money(s.discount)} note={s.bookings ? `Giá trị đơn trung bình ${money(Math.round(s.revenue / s.bookings))}` : undefined} />
            <Kpi icon={<RollbackOutlined />} tone="rose" label="Tỉ lệ hủy sau thanh toán" value={`${s.cancelRate.toLocaleString('vi-VN')}%`} note={`${s.cancelled} đơn · đã hoàn ${money(s.refunded)}${s.owed ? ` · còn nợ khách ${money(s.owed)}` : ''}`} />
          </div>
          <section className="card">
            <h3 className="chart-title">Doanh thu theo ngày</h3>
            {view === 'chart' ? (
              <BarChart rows={days.map((d) => ({ key: d.day, label: d.day.slice(8) + '/' + d.day.slice(5, 7), value: d.revenue, tip: `${dmy(d.day)}: ${money(d.revenue)} · ${d.bookings} đơn` }))} />
            ) : (
              <Table size="small" rowKey="day" dataSource={days} columns={[{ title: 'Ngày', dataIndex: 'day', render: dmy }, { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money }, { title: 'Số đơn', dataIndex: 'bookings', align: 'right' }]} />
            )}
          </section>
          <div className="admin-grid">
            {groups.map(([title, head, rows, label]) => (
              <section className="card" key={title}>
                <h3 className="chart-title">{title}</h3>
                {view === 'chart' ? (
                  <HBars rows={bars(rows, label)} empty="Chưa có doanh thu" />
                ) : (
                  <Table
                    size="small"
                    rowKey="name"
                    pagination={false}
                    dataSource={rows}
                    scroll={{ x: true }}
                    columns={[
                      { title: head, dataIndex: 'name', render: (v: string) => label[v] ?? v },
                      { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money },
                      { title: 'Tỉ trọng', dataIndex: 'revenue', key: 'share', align: 'right', render: share },
                      { title: 'Số đơn', dataIndex: 'bookings', align: 'right' },
                      { title: 'Số vé', dataIndex: 'tickets', align: 'right' },
                    ]}
                  />
                )}
              </section>
            ))}
          </div>
          <section className="card">
            <h3 className="chart-title">{view === 'chart' ? 'Chuyến lấp đầy cao nhất' : 'Lấp đầy theo chuyến'}</h3>
            {view === 'chart' ? (
              <HBars
                max={100}
                rows={[...s.tripRows]
                  .sort((a, b) => b.occupancy - a.occupancy)
                  .slice(0, 8)
                  .map((t) => ({ key: String(t.id), label: `${fmtDay(t.departAt).slice(0, 5)} ${fmtTime(t.departAt)} · ${t.route}`, value: t.occupancy, text: `${t.occupancy.toLocaleString('vi-VN')}%`, tip: `${t.route} ${fmtDateTime(t.departAt)}: ${t.sold}/${t.total} ghế` }))}
              />
            ) : (
              <Table
                size="small"
                rowKey="id"
                dataSource={s.tripRows}
                scroll={{ x: true }}
                columns={[
                  { title: 'Khởi hành', dataIndex: 'departAt', render: fmtDateTime },
                  { title: 'Tuyến', dataIndex: 'route' },
                  { title: 'Loại xe', dataIndex: 'busType' },
                  { title: 'Đã bán', render: (_, t) => `${t.sold}/${t.total}`, align: 'right' },
                  { title: 'Lấp đầy', dataIndex: 'occupancy', align: 'right', render: (v: number) => `${v.toLocaleString('vi-VN')}%`, sorter: (a, b) => a.occupancy - b.occupancy },
                  { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money, sorter: (a, b) => a.revenue - b.revenue },
                  { title: 'Còn nợ khách', dataIndex: 'owed', align: 'right', render: (v: number) => (v ? money(v) : '—') },
                ]}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
