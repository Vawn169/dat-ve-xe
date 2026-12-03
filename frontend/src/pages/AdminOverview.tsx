import { CalendarOutlined, CarOutlined, DollarOutlined, ReloadOutlined, RightOutlined, TagsOutlined } from '@ant-design/icons';
import { Alert, Empty, Skeleton, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { BarChart, Delta, HBars, Kpi, shortMoney } from '../components/charts';
import { STATUS, addDays, fmtDateTime, money } from '../format';
import type { BookingStatus } from '../types';
import { errMsg } from './Admin';

interface Sales {
  revenue: number;
  bookings: number;
  tickets: number;
}
interface Overview {
  today: string;
  sales: { today: Sales; yesterday: Sales; month: Sales };
  tripsToday: number;
  todo: { refundDue: number; refundDueAmount: number; needsRefund: number; pendingPayment: number; openSupport: number; emptyTrips: number };
  byDay: { day: string; revenue: number; bookings: number }[];
  topRoutes: { route: string; revenue: number; bookings: number }[];
  upcomingCount: number;
  upcoming: { id: number; departAt: string; route: string; operatorName: string; plateNumber: string; sold: number; total: number; occupancy: number }[];
  recent: { code: string; status: BookingStatus; channel: 'ONLINE' | 'COUNTER'; totalAmount: number; contactName: string; createdAt: string; route: string }[];
}

/** Tổng quan: số liệu hôm nay, việc cần xử lý, chuyến sắp chạy, đơn mới */
export function OverviewPanel() {
  const [d, setD] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = () => {
    setLoading(true);
    api<Overview>('/admin/overview')
      .then((r) => {
        setD(r);
        setErr(null);
      })
      .catch((e) => setErr(errMsg(e, 'Không tải được số liệu tổng quan')))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000); // tự cập nhật mỗi phút
    return () => clearInterval(t);
  }, []);

  if (!d) return err ? <Alert type="error" showIcon message={err} action={<button className="btn-ghost" onClick={load}>Thử lại</button>} /> : <Skeleton active />;

  const { today, yesterday, month } = d.sales;
  const byDay = new Map(d.byDay.map((x) => [x.day, x]));
  const week = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(d.today, i - 6);
    return byDay.get(day) ?? { day, revenue: 0, bookings: 0 };
  });
  const todo = [
    { n: d.todo.refundDue, text: `Khoản cần hoàn riêng (${money(d.todo.refundDueAmount)})`, to: '?muc=ve' },
    { n: d.todo.needsRefund, text: 'Đơn đã trả tiền, chờ hoàn', to: '?muc=ve&status=NEEDS_REFUND' },
    { n: d.todo.openSupport, text: 'Yêu cầu hỗ trợ chưa trả lời', to: '?muc=ho-tro' },
    { n: d.todo.pendingPayment, text: 'Đơn đang chờ khách thanh toán', to: '?muc=ve&status=PENDING_PAYMENT' },
    { n: d.todo.emptyTrips, text: 'Chuyến trong 24 giờ tới chưa bán vé nào', to: '?muc=chuyen' },
  ].filter((x) => x.n > 0);

  return (
    <div>
      <div className="toolbar">
        <span className="hint">Doanh thu bán tính theo ngày thanh toán, không gồm đơn đã hủy. Số liệu tự cập nhật mỗi phút.</span>
        <button className="btn-ghost" onClick={load} disabled={loading}>
          <ReloadOutlined spin={loading} /> Làm mới
        </button>
      </div>
      {err && <Alert type="warning" showIcon message={`${err}. Đang hiện số liệu của lần tải trước.`} style={{ marginBottom: 12 }} />}
      <div className="kpis">
        <Kpi icon={<DollarOutlined />} tone="green" label="Doanh thu bán hôm nay" value={money(today.revenue)} note={<Delta now={today.revenue} before={yesterday.revenue} label="cả ngày hôm qua" />} />
        <Kpi icon={<TagsOutlined />} tone="blue" label="Vé bán hôm nay" value={today.tickets.toLocaleString('vi-VN')} note={`${today.bookings} đơn · hôm qua ${yesterday.tickets} vé`} />
        <Kpi icon={<CalendarOutlined />} tone="amber" label="Doanh thu bán tháng này" value={money(month.revenue)} note={`${month.bookings} đơn · ${month.tickets} vé`} />
        <Kpi icon={<CarOutlined />} tone="rose" label="Chuyến chạy hôm nay" value={d.tripsToday.toLocaleString('vi-VN')} note={`${d.upcomingCount} chuyến trong 24 giờ tới`} />
      </div>

      <div className="admin-grid">
        <section className="card">
          <h3 className="chart-title">Doanh thu bán 7 ngày gần nhất</h3>
          <BarChart
            label="Doanh thu bán 7 ngày gần nhất"
            rows={week.map((x) => ({ key: x.day, label: `${x.day.slice(8)}/${x.day.slice(5, 7)}`, value: x.revenue, tip: `${x.day.split('-').reverse().join('/')}: ${money(x.revenue)} · ${x.bookings} đơn` }))}
          />
        </section>
        <section className="card">
          <h3 className="chart-title">Việc cần xử lý</h3>
          {!todo.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có việc nào cần xử lý" />}
          <div className="todo-list">
            {todo.map((x) => (
              <Link key={x.text} to={x.to}>
                <b>{x.n}</b>
                <span>{x.text}</span>
                <RightOutlined />
              </Link>
            ))}
          </div>
        </section>
        <section className="card">
          <h3 className="chart-title">Chuyến chạy trong 24 giờ tới</h3>
          <HBars
            max={100}
            empty="Không có chuyến nào"
            rows={d.upcoming.map((t) => ({
              key: String(t.id),
              label: `${fmtDateTime(t.departAt)} · ${t.route}`,
              value: t.occupancy,
              text: `${t.sold}/${t.total}`,
              tip: `${t.route} · ${t.operatorName} · ${t.plateNumber}: đã bán ${t.sold}/${t.total} ghế (${t.occupancy}%)`,
            }))}
          />
          {d.upcomingCount > d.upcoming.length && <p className="hint">Còn {d.upcomingCount - d.upcoming.length} chuyến khác, xem ở mục Chuyến & lịch chạy.</p>}
        </section>
        <section className="card">
          <h3 className="chart-title">Tuyến bán chạy (30 ngày gần nhất)</h3>
          <HBars rows={d.topRoutes.map((r) => ({ key: r.route, label: r.route, value: r.revenue, text: shortMoney(r.revenue), tip: `${r.route}: ${money(r.revenue)} · ${r.bookings} đơn` }))} />
        </section>
      </div>

      <section className="card">
        <div className="page-head">
          <h3 className="chart-title">Đơn mới nhất</h3>
          <Link to="?muc=ve">Xem tất cả</Link>
        </div>
        <Table
          size="small"
          rowKey="code"
          pagination={false}
          dataSource={d.recent}
          scroll={{ x: true }}
          columns={[
            { title: 'Mã vé', dataIndex: 'code', render: (v: string) => <Link to={`?muc=ve&q=${v}`}>{v}</Link> },
            { title: 'Khách', dataIndex: 'contactName' },
            { title: 'Tuyến', dataIndex: 'route' },
            { title: 'Kênh', dataIndex: 'channel', render: (v) => (v === 'COUNTER' ? 'Tại quầy' : 'Online') },
            { title: 'Đặt lúc', dataIndex: 'createdAt', render: fmtDateTime },
            { title: 'Tiền', dataIndex: 'totalAmount', render: money, align: 'right' },
            { title: 'Trạng thái', dataIndex: 'status', render: (v: BookingStatus) => <Tag color={STATUS[v].color}>{STATUS[v].label}</Tag> },
          ]}
        />
      </section>
    </div>
  );
}
