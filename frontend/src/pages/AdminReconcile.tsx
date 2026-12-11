import { BankOutlined, DollarOutlined, RollbackOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, DatePicker, Skeleton, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Kpi } from '../components/charts';
import { PROVIDER, REFUND_REASON, REFUND_STATUS, fmtDateTime, money, vnToday } from '../format';
import { errMsg } from './Admin';

interface StaffRow {
  staffId: number | null;
  name: string;
  cashTickets: number;
  cash: number;
  cashRefunded: number;
  cashToHandIn: number;
  bankConfirmed: number;
  bankCount: number;
}
interface OwedRow {
  refundId: number;
  code: string;
  contactName: string | null;
  contactPhone: string | null;
  amount: number;
  reason: string;
  status: string;
  provider: string;
  createdAt: string;
}
interface Reconcile {
  date: string;
  totals: { cash: number; bank: number; online: number; received: number; refunded: number; net: number; owed: number; bankPending: number };
  byProvider: { provider: string; count: number; amount: number }[];
  staffs: StaffRow[];
  owed: OwedRow[];
}

/** Đối soát cuối ngày (mục "Đối soát cuối ngày"): đếm két theo nhân viên, chuyển khoản, tiền hoàn, còn nợ khách */
export function ReconcilePanel() {
  const [date, setDate] = useState(vnToday());
  const [d, setD] = useState<Reconcile | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setD(null);
    setErr(null);
    api<Reconcile>(`/admin/finance/reconcile?date=${date}`)
      .then((r) => live && setD(r))
      .catch((e) => live && setErr(errMsg(e, 'Không tải được số liệu đối soát')));
    return () => {
      live = false;
    };
  }, [date]);

  const t = d?.totals;
  return (
    <div>
      <div className="toolbar">
        <DatePicker id="reconcile-date" value={dayjs(date)} allowClear={false} format="DD/MM/YYYY" onChange={(v) => v && setDate(v.format('YYYY-MM-DD'))} />
      </div>
      <p className="hint">
        Tính theo lúc tiền vào / ra trong ngày (không theo ngày xe chạy). Tiền mặt mỗi người phải nộp = tiền mặt bán tại quầy − tiền mặt đã trả lại khách. "Còn nợ khách" là mọi khoản phải hoàn chưa trả xong, không chỉ của ngày này.
      </p>
      {err && <Alert type="error" showIcon message={err} />}
      {!d && !err && <Skeleton active />}
      {d && t && (
        <>
          {t.bankPending > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={
                <>
                  Còn {t.bankPending} khoản chuyển khoản chưa xác nhận. <Link to="/quan-tri?muc=chuyen-khoan">Xem và xác nhận</Link>
                </>
              }
            />
          )}
          <div className="kpis">
            <Kpi
              icon={<DollarOutlined />}
              tone="green"
              label="Tiền vào trong ngày"
              value={money(t.received)}
              note={`Tiền mặt ${money(t.cash)} · chuyển khoản ${money(t.bank)}${t.online ? ` · online ${money(t.online)}` : ''}`}
            />
            <Kpi icon={<RollbackOutlined />} tone="amber" label="Đã hoàn ra trong ngày" value={money(t.refunded)} />
            <Kpi icon={<BankOutlined />} tone="blue" label="Còn lại" value={money(t.net)} note="Tiền vào − đã hoàn ra" />
            <Kpi icon={<WarningOutlined />} tone={t.owed ? 'rose' : 'blue'} label="Còn nợ khách" value={money(t.owed)} note={t.owed ? `${d.owed.length} khoản chưa trả xong` : 'Không nợ khách đồng nào'} />
          </div>

          <section className="card">
            <h3 className="chart-title">Theo nhân viên</h3>
            <Table
              size="small"
              rowKey={(r) => String(r.staffId)}
              dataSource={d.staffs}
              pagination={false}
              scroll={{ x: true }}
              locale={{ emptyText: 'Ngày này chưa có tiền mặt hay chuyển khoản nào do nhân viên xử lý' }}
              columns={[
                { title: 'Nhân viên', dataIndex: 'name' },
                { title: 'Vé bán tiền mặt', dataIndex: 'cashTickets', align: 'right' },
                { title: 'Tiền mặt thu', dataIndex: 'cash', align: 'right', render: money },
                { title: 'Đã trả lại khách', dataIndex: 'cashRefunded', align: 'right', render: (v: number) => (v ? `−${money(v)}` : '—') },
                { title: 'Tiền mặt phải nộp', dataIndex: 'cashToHandIn', align: 'right', render: (v: number) => <b>{money(v)}</b> },
                { title: 'Chuyển khoản đã xác nhận', align: 'right', render: (_, r) => (r.bankCount ? `${money(r.bankConfirmed)} (${r.bankCount} khoản)` : '—') },
              ]}
            />
          </section>

          <section className="card">
            <h3 className="chart-title">Còn nợ khách ({d.owed.length})</h3>
            <Table
              size="small"
              rowKey="refundId"
              dataSource={d.owed}
              pagination={{ pageSize: 20, hideOnSinglePage: true }}
              scroll={{ x: true }}
              locale={{ emptyText: 'Không còn khoản nào phải hoàn cho khách' }}
              columns={[
                { title: 'Mã vé', dataIndex: 'code', render: (c: string) => <Link to={`/quan-tri?muc=ve&q=${c}`}>{c}</Link> },
                { title: 'Khách', render: (_, r) => [r.contactName, r.contactPhone].filter(Boolean).join(' · ') || '—' },
                { title: 'Số tiền', dataIndex: 'amount', align: 'right', render: money },
                { title: 'Lý do', dataIndex: 'reason', render: (v: string) => REFUND_REASON[v] ?? v },
                { title: 'Trả lại bằng', dataIndex: 'provider', render: (v: string) => PROVIDER[v] ?? v },
                { title: 'Trạng thái', dataIndex: 'status', render: (v: string) => <Tag color={REFUND_STATUS[v]?.color}>{REFUND_STATUS[v]?.label ?? v}</Tag> },
                { title: 'Từ lúc', dataIndex: 'createdAt', render: fmtDateTime },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
