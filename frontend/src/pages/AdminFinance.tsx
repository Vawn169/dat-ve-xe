import { CarOutlined, DollarOutlined, FallOutlined, RiseOutlined, WalletOutlined } from '@ant-design/icons';
import { Alert, DatePicker, Drawer, Empty, Form, Input, InputNumber, Popconfirm, Select, Skeleton, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { HBars, Kpi, shortMoney } from '../components/charts';
import { addDays, fmtDateTime, money, vnToday } from '../format';
import { message } from '../notify';
import { errMsg } from './Admin';

export const COST_CATEGORY: Record<string, string> = {
  FUEL: 'Nhiên liệu',
  DRIVER: 'Tài xế, phụ xe',
  TOLL: 'Phí cầu đường',
  STATION: 'Phí bến bãi',
  OTHER: 'Khác',
};

interface TripProfit {
  tripId: number;
  departAt: string;
  status: string;
  routeId: number;
  route: string;
  plate: string;
  tickets: number;
  revenue: number;
  owed: number;
  cost: number;
  profit: number;
  hasCost: boolean;
}
interface Profit {
  from: string;
  to: string;
  totals: { trips: number; revenue: number; owed: number; cost: number; profit: number; missingCost: number };
  costByCategory: Record<string, number>;
  routes: { routeId: number; route: string; trips: number; revenue: number; cost: number; profit: number; missingCost: number }[];
  trips: TripProfit[];
}
interface CostItem {
  id: number;
  category: string;
  amount: number;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
}

/** Lời/lỗ có dấu +/− rõ ràng, màu chỉ để nhìn nhanh */
const Pl = ({ v }: { v: number }) => <span className={v < 0 ? 'pl-neg' : 'pl-pos'}>{v > 0 ? '+' : v < 0 ? '−' : ''}{money(Math.abs(v))}</span>;

/** Chi phí từng chuyến và lời/lỗ theo chuyến, theo tuyến */
export function FinancePanel() {
  const today = vnToday();
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(firstOfMonth, -1);
  const presets: { label: string; value: [string, string] }[] = [
    { label: 'Tháng này', value: [firstOfMonth, today] },
    { label: 'Tháng trước', value: [`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd] },
    { label: '7 ngày qua', value: [addDays(today, -6), today] },
    { label: '30 ngày qua', value: [addDays(today, -29), today] },
  ];
  const [range, setRange] = useState<[string, string]>(presets[0].value);
  const [d, setD] = useState<Profit | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<TripProfit | null>(null);

  useEffect(() => {
    let live = true;
    setErr(null);
    api<Profit>(`/admin/finance/profit?from=${range[0]}&to=${range[1]}`)
      .then((r) => live && setD(r))
      .catch((e) => live && setErr(errMsg(e, 'Không tải được báo cáo lời/lỗ')));
    return () => {
      live = false;
    };
  }, [range, tick]);

  const t = d?.totals;
  const margin = t && t.revenue > 0 ? `${((t.profit / t.revenue) * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}% doanh thu` : undefined;
  const cats = d ? Object.entries(COST_CATEGORY).map(([k, label]) => ({ key: k, label, value: d.costByCategory[k] ?? 0 })).filter((r) => r.value > 0) : [];

  return (
    <div>
      <div className="toolbar">
        <DatePicker.RangePicker
          id="finance-range"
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
      </div>
      <p className="hint">
        Tính theo ngày chuyến chạy. Doanh thu = tiền đã nhận cho vé của chuyến − tiền đã hoàn xong cho khách (phí hủy vé nhà xe giữ được tính vào doanh thu; giống Tổng quan và Thống kê). Khoản hoàn chưa trả hiện riêng ở "Còn nợ khách". Chi phí do quản trị nhập cho từng chuyến. Tối đa 92 ngày mỗi lần xem.
      </p>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}
      {!d && !err && <Skeleton active />}
      {d && t && (
        <>
          <div className="kpis">
            <Kpi icon={<DollarOutlined />} tone="green" label="Doanh thu" value={money(t.revenue)} note={`${t.trips} chuyến${t.owed ? ` · còn nợ khách ${money(t.owed)}` : ''}`} />
            <Kpi icon={<WalletOutlined />} tone="amber" label="Chi phí" value={money(t.cost)} />
            <Kpi icon={t.profit < 0 ? <FallOutlined /> : <RiseOutlined />} tone={t.profit < 0 ? 'rose' : 'green'} label={t.profit < 0 ? 'Lỗ' : 'Lời'} value={money(Math.abs(t.profit))} note={margin} />
            <Kpi icon={<CarOutlined />} tone={t.missingCost ? 'rose' : 'blue'} label="Chuyến chưa nhập chi phí" value={t.missingCost.toLocaleString('vi-VN')} note={t.missingCost ? 'Lời của các chuyến này đang tính như chi phí 0đ' : 'Đủ chi phí'} />
          </div>
          <div className="admin-grid">
            <section className="card">
              <h3 className="chart-title">Theo tuyến</h3>
              <Table
                size="small"
                rowKey="routeId"
                pagination={false}
                dataSource={d.routes}
                scroll={{ x: true }}
                locale={{ emptyText: 'Không có chuyến trong khoảng này' }}
                columns={[
                  { title: 'Tuyến', dataIndex: 'route' },
                  { title: 'Chuyến', dataIndex: 'trips', align: 'right' },
                  { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money },
                  { title: 'Chi phí', dataIndex: 'cost', align: 'right', render: money },
                  { title: 'Lời/lỗ', dataIndex: 'profit', align: 'right', render: (v: number) => <Pl v={v} /> },
                ]}
              />
            </section>
            <section className="card">
              <h3 className="chart-title">Chi phí theo loại</h3>
              <HBars rows={cats.map((c) => ({ ...c, text: shortMoney(c.value), tip: `${c.label}: ${money(c.value)}` }))} empty="Chưa nhập chi phí" />
            </section>
          </div>
          <section className="card">
            <h3 className="chart-title">Theo chuyến</h3>
            <Table
              size="small"
              rowKey="tripId"
              dataSource={d.trips}
              pagination={d.trips.length > 20 ? { pageSize: 20 } : false}
              scroll={{ x: true }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có chuyến trong khoảng này" /> }}
              columns={[
                { title: 'Giờ chạy', dataIndex: 'departAt', render: fmtDateTime },
                { title: 'Tuyến', render: (_, r) => (<>{r.route}{r.status === 'CANCELLED' && <Tag style={{ marginLeft: 6 }}>Đã hủy</Tag>}</>) },
                { title: 'Xe', dataIndex: 'plate' },
                { title: 'Vé', dataIndex: 'tickets', align: 'right' },
                { title: 'Doanh thu', dataIndex: 'revenue', align: 'right', render: money },
                { title: 'Chi phí', align: 'right', render: (_, r) => (r.hasCost ? money(r.cost) : <Tag color="orange">Chưa nhập</Tag>) },
                { title: 'Lời/lỗ', dataIndex: 'profit', align: 'right', render: (v: number) => <Pl v={v} /> },
                {
                  title: '',
                  render: (_, r) => (
                    <button className="btn-outline" onClick={() => setOpen(r)} aria-label={`Chi phí chuyến ${r.route} ${fmtDateTime(r.departAt)}`}>
                      Chi phí
                    </button>
                  ),
                },
              ]}
            />
          </section>
        </>
      )}
      <CostDrawer key={open?.tripId ?? 0} trip={open} onClose={() => setOpen(null)} onChanged={() => setTick((x) => x + 1)} />
    </div>
  );
}

/** Nhập / xóa khoản chi của một chuyến */
function CostDrawer({ trip, onClose, onChanged }: { trip: TripProfit | null; onClose: () => void; onChanged: () => void }) {
  const [costs, setCosts] = useState<CostItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const load = (id: number) =>
    api<{ costs: CostItem[] }>(`/admin/finance/trips/${id}/costs`)
      .then((r) => setCosts(r.costs))
      .catch((e) => message.error(errMsg(e, 'Không tải được chi phí')));
  useEffect(() => {
    if (trip) load(trip.tripId);
  }, [trip?.tripId]);
  if (!trip) return null;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      message.success(ok);
      await load(trip.tripId);
      onChanged();
    } catch (e) {
      message.error(errMsg(e, 'Không lưu được'));
    } finally {
      setBusy(false);
    }
  };
  const add = (v: { category: string; amount: number; note?: string }) =>
    run(async () => {
      await api(`/admin/finance/trips/${trip.tripId}/costs`, { method: 'POST', body: { category: v.category, amount: v.amount, note: v.note || undefined } });
      form.resetFields(['amount', 'note']);
    }, 'Đã thêm khoản chi');
  const total = (costs ?? []).reduce((a, c) => a + c.amount, 0);

  return (
    <Drawer open title={`Chi phí: ${trip.route}`} onClose={onClose} width="min(480px, 100vw)">
      <p className="muted">
        {fmtDateTime(trip.departAt)} · xe {trip.plate} · doanh thu {money(trip.revenue)}
      </p>
      {!costs ? (
        <Skeleton active />
      ) : (
        <>
          {!costs.length && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa nhập khoản chi nào">
              <button className="btn-outline" disabled={busy} onClick={() => run(() => api(`/admin/finance/trips/${trip.tripId}/costs/copy-last`, { method: 'POST' }), 'Đã chép chi phí chuyến trước cùng tuyến')}>
                Chép từ chuyến trước cùng tuyến
              </button>
            </Empty>
          )}
          {!!costs.length && (
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={costs}
              columns={[
                { title: 'Loại', dataIndex: 'category', render: (c: string) => COST_CATEGORY[c] ?? c },
                { title: 'Ghi chú', dataIndex: 'note', render: (n: string | null, c) => <>{n}<div className="muted small">{c.createdBy ?? ''}</div></> },
                { title: 'Số tiền', dataIndex: 'amount', align: 'right', render: money },
                {
                  title: '',
                  render: (_, c) => (
                    <Popconfirm title="Xóa khoản chi này?" okText="Xóa" cancelText="Không" onConfirm={() => run(() => api(`/admin/finance/costs/${c.id}`, { method: 'DELETE' }), 'Đã xóa khoản chi')}>
                      <button className="btn-ghost" disabled={busy}>Xóa</button>
                    </Popconfirm>
                  ),
                },
              ]}
              summary={() => (
                <Table.Summary.Row>
                  <Table.Summary.Cell index={0} colSpan={2}><b>Tổng chi</b></Table.Summary.Cell>
                  <Table.Summary.Cell index={2} align="right"><b>{money(total)}</b></Table.Summary.Cell>
                  <Table.Summary.Cell index={3} />
                </Table.Summary.Row>
              )}
            />
          )}
          <p style={{ marginTop: 12 }}>
            Lời/lỗ chuyến này: <b><Pl v={trip.revenue - total} /></b>
          </p>
          <h4>Thêm khoản chi</h4>
          <Form form={form} layout="vertical" onFinish={add} requiredMark={false} initialValues={{ category: 'FUEL' }}>
            <Form.Item name="category" label="Loại" rules={[{ required: true }]}>
              <Select id="cost-category" options={Object.entries(COST_CATEGORY).map(([value, label]) => ({ value, label }))} />
            </Form.Item>
            <Form.Item name="amount" label="Số tiền (đ)" rules={[{ required: true, message: 'Nhập số tiền' }]}>
              <InputNumber<number>
                id="cost-amount"
                min={1}
                max={1_000_000_000}
                precision={0}
                style={{ width: '100%' }}
                formatter={(v) => (v == null || `${v}` === '' ? '' : Number(v).toLocaleString('vi-VN'))}
                // Ô trống phải là trống (không thành 0) để báo "Nhập số tiền"
                parser={(v) => {
                  const n = (v ?? '').replace(/\D/g, '');
                  return (n ? Number(n) : null) as number;
                }}
              />
            </Form.Item>
            <Form.Item name="note" label="Ghi chú">
              <Input id="cost-note" maxLength={200} placeholder="VD: đổ dầu tại bến, phí BOT…" />
            </Form.Item>
            <button className="btn-primary" type="submit" disabled={busy}>
              Thêm
            </button>
          </Form>
        </>
      )}
    </Drawer>
  );
}
