import { CarOutlined, DollarOutlined, PieChartOutlined, ReloadOutlined, TagsOutlined } from '@ant-design/icons';
import { Alert, Empty, Progress, Skeleton, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { BarChart, Delta, HBars, Kpi, shortMoney } from '../components/charts';
import { STATUS, addDays, channelLabel, fmtDateTime, money } from '../format';
import type { BookingStatus } from '../types';
import { errMsg } from './Admin';

interface Sales {
  revenue: number;
  owed: number;
  bookings: number;
  tickets: number;
}
interface Overview {
  today: string;
  sales: { today: Sales; yesterday: Sales; month: Sales };
  cashToday: { received: number; refunded: number };
  tripsToday: number;
  runningNow: number;
  occupancyToday: number;
  todo: { bankPending: number; almostFull: number; refundDue: number; refundDueAmount: number; needsRefund: number; pendingPayment: number; openSupport: number; emptyTrips: number };
  byDay: { day: string; revenue: number; bookings: number }[];
  topRoutes: { route: string; revenue: number; bookings: number }[];
  upcomingCount: number;
  upcoming: { id: number; departAt: string; route: string; operatorName: string; plateNumber: string; sold: number; total: number; occupancy: number }[];
  recent: { code: string; status: BookingStatus; channel: 'ONLINE' | 'COUNTER'; source: 'WEB' | 'APP' | null; totalAmount: number; contactName: string; createdAt: string; route: string }[];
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
    { n: d.todo.bankPending, title: 'Chuyển khoản chờ xác nhận', text: 'Đối chiếu sao kê rồi xác nhận để giao vé', to: '?muc=chuyen-khoan', act: 'Xác nhận', tone: 'amber' },
    { n: d.todo.openSupport, title: 'Yêu cầu hỗ trợ chưa trả lời', text: 'Khách đang chờ phản hồi', to: '?muc=ho-tro', act: 'Trả lời', tone: 'red' },
    { n: d.todo.almostFull, title: 'Chuyến sắp hết chỗ', text: 'Chuyến trong 24 giờ tới còn 1–3 ghế trống', to: '?muc=chuyen', act: 'Xem chuyến', tone: 'green' },
    { n: d.todo.refundDue, title: 'Hoàn tiền cần người xử lý', text: `Tổng ${money(d.todo.refundDueAmount)}: trả tay tiền mặt/chuyển khoản hoặc cổng từ chối`, to: '?muc=ve', act: 'Xử lý', tone: 'red' },
    { n: d.todo.needsRefund, title: 'Đơn đã trả tiền, chờ hoàn', text: 'Chuyến bị hủy sau khi khách thanh toán', to: '?muc=ve&status=NEEDS_REFUND', act: 'Xử lý', tone: 'amber' },
    { n: d.todo.pendingPayment, title: 'Đơn chờ khách thanh toán', text: 'Ghế đang được giữ, hết hạn thì tự hủy', to: '?muc=ve&status=PENDING_PAYMENT', act: 'Xem', tone: 'blue' },
    { n: d.todo.emptyTrips, title: 'Chuyến chưa bán vé nào', text: 'Khởi hành trong 24 giờ tới', to: '?muc=chuyen', act: 'Xem chuyến', tone: 'blue' },
  ].filter((x) => x.n > 0);
  const todoTotal = todo.reduce((s, x) => s + x.n, 0);

  return (
    <div>
      <div className="toolbar">
        <span className="hint">
          Doanh thu = tiền đã nhận − tiền đã hoàn xong, tính theo ngày xe chạy (giống trang Thống kê và Lời/lỗ). Tiền vào két hôm nay {money(d.cashToday.received)}, đã hoàn ra {money(d.cashToday.refunded)}
          {today.owed > 0 && <>, chuyến hôm nay còn nợ khách {money(today.owed)}</>}. Số liệu tự cập nhật mỗi phút.
        </span>
        <button className="btn-ghost" onClick={load} disabled={loading}>
          <ReloadOutlined spin={loading} /> Làm mới
        </button>
      </div>
      {err && <Alert type="warning" showIcon message={`${err}. Đang hiện số liệu của lần tải trước.`} style={{ marginBottom: 12 }} />}
      <div className="kpis">
        <Kpi icon={<DollarOutlined />} tone="green" label="Doanh thu chuyến hôm nay" value={money(today.revenue)} note={<Delta now={today.revenue} before={yesterday.revenue} label="cả ngày hôm qua" />} />
        <Kpi icon={<TagsOutlined />} tone="blue" label="Vé chuyến hôm nay" value={today.tickets.toLocaleString('vi-VN')} note={`${today.bookings} đơn · hôm qua ${yesterday.tickets} vé`} />
        <Kpi icon={<CarOutlined />} tone="amber" label="Chuyến đang chạy" value={d.runningNow.toLocaleString('vi-VN')} note={`${d.tripsToday} chuyến chạy hôm nay · tháng này ${money(month.revenue)}`} />
        <Kpi
          icon={<PieChartOutlined />}
          tone="rose"
          label="Tỉ lệ lấp đầy hôm nay"
          value={`${d.occupancyToday.toLocaleString('vi-VN')}%`}
          note={<Progress percent={d.occupancyToday} showInfo={false} size="small" strokeColor="#0b7a5e" aria-label="Tỉ lệ ghế đã bán hôm nay" />}
        />
      </div>

      <div className="ov-grid">
        <section className="card">
          <h3 className="chart-title">Doanh thu 7 ngày gần nhất</h3>
          <BarChart
            label="Doanh thu bán 7 ngày gần nhất"
            rows={week.map((x) => ({ key: x.day, label: `${x.day.slice(8)}/${x.day.slice(5, 7)}`, value: x.revenue, tip: `${x.day.split('-').reverse().join('/')}: ${money(x.revenue)} · ${x.bookings} đơn` }))}
          />
        </section>
        <section className="card">
          <div className="page-head">
            <h3 className="chart-title">Doanh thu theo tuyến</h3>
            <Link to="?muc=thong-ke">Chi tiết</Link>
          </div>
          <p className="hint">30 ngày gần nhất, 5 tuyến cao nhất</p>
          <HBars rows={d.topRoutes.map((r) => ({ key: r.route, label: r.route, value: r.revenue, text: shortMoney(r.revenue), tip: `${r.route}: ${money(r.revenue)} · ${r.bookings} đơn` }))} />
        </section>
      </div>

      <div className="ov-grid">
        <section className="card">
          <div className="page-head">
            <h3 className="chart-title">Chuyến sắp khởi hành</h3>
            <Link to="?muc=chuyen">Xem tất cả chuyến</Link>
          </div>
          <Table
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={d.upcoming}
            scroll={{ x: true }}
            locale={{ emptyText: 'Không có chuyến nào trong 24 giờ tới' }}
            columns={[
              { title: 'Giờ chạy', dataIndex: 'departAt', render: fmtDateTime },
              { title: 'Tuyến', dataIndex: 'route' },
              { title: 'Xe', render: (_, t) => `${t.operatorName} · ${t.plateNumber}` },
              {
                title: 'Ghế đã bán',
                render: (_, t) => (
                  <div className="seat-sold">
                    <span>
                      {t.sold}/{t.total} <small>{t.occupancy}%</small>
                    </span>
                    <Progress percent={t.occupancy} showInfo={false} size="small" strokeColor="#0b7a5e" />
                  </div>
                ),
              },
              {
                title: 'Trạng thái',
                render: (_, t) =>
                  t.sold >= t.total ? <Tag color="blue">Hết chỗ</Tag> : t.total - t.sold <= 3 ? <Tag color="orange">Sắp hết chỗ</Tag> : t.sold === 0 ? <Tag>Chưa bán vé</Tag> : <Tag color="green">Đang bán</Tag>,
              },
              { title: 'Thao tác', render: () => <Link to="?muc=chuyen">Chi tiết</Link> },
            ]}
          />
          {d.upcomingCount > d.upcoming.length && <p className="hint">Còn {d.upcomingCount - d.upcoming.length} chuyến khác, xem ở mục Chuyến & lịch chạy.</p>}
        </section>
        <section className="card">
          <div className="page-head">
            <h3 className="chart-title">Việc cần xử lý</h3>
            {todoTotal > 0 && <span className="todo-count">{todoTotal} mục</span>}
          </div>
          {!todo.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có việc nào cần xử lý" />}
          <div className="todo-cards">
            {todo.map((x) => (
              <div key={x.title} className={`todo-card ${x.tone}`}>
                <div>
                  <b>{x.title}</b>
                  <small>
                    <strong>{x.n}</strong> · {x.text}
                  </small>
                </div>
                <Link className="btn-outline" to={x.to}>
                  {x.act}
                </Link>
              </div>
            ))}
          </div>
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
            { title: 'Kênh', dataIndex: 'channel', render: (_v, r) => channelLabel(r) },
            { title: 'Đặt lúc', dataIndex: 'createdAt', render: fmtDateTime },
            { title: 'Tiền', dataIndex: 'totalAmount', render: money, align: 'right' },
            { title: 'Trạng thái', dataIndex: 'status', render: (v: BookingStatus) => <Tag color={STATUS[v].color}>{STATUS[v].label}</Tag> },
          ]}
        />
      </section>
    </div>
  );
}
