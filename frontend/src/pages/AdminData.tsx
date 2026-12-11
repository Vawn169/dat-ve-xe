import { Alert, Checkbox, DatePicker, Drawer, Empty, Form, Grid, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Skeleton, Switch, Table, Tag } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { GENDER, PAYMENT_STATUS, PROVIDER, REFUND_REASON, REFUND_STATUS, STATUS, channelLabel, fmtDateTime, fmtDay, money } from '../format';
import { message } from '../notify';
import type { Booking, BookingStatus, RefundReason, RefundStatus, Role } from '../types';
import { errMsg } from './Admin';
import { SUPPORT_STATUS, SUPPORT_TYPE, type SupportItem } from './Support';

// ======================= Đơn / vé (F28) =======================

interface RefundRow {
  id: number;
  amount: number;
  reason: RefundReason;
  status: RefundStatus;
  attempts: number;
  lastError: string | null;
  providerRef: string | null;
  createdAt: string;
  processedAt: string | null;
  payment: { provider: string; txnRef: string };
  booking: { code: string; contactName: string; contactPhone: string };
  processedBy: { fullName: string } | null;
}

const NEED_ACTION: RefundStatus[] = ['MANUAL', 'FAILED'];
type RefundView = 'todo' | 'PENDING' | 'SUCCESS';

/**
 * Hoàn tiền: hủy/đổi vé hoặc khách trả thừa thì hệ thống tự ghi yêu cầu hoàn và gửi cổng thanh toán.
 * Ở đây chỉ còn việc của người: trả tay tiền mặt/chuyển khoản, hoặc xử lý lệnh cổng từ chối.
 */
function RefundsBox() {
  const { user } = useAuth();
  const [rows, setRows] = useState<RefundRow[] | null>(null);
  const [view, setView] = useState<RefundView>('todo');
  const [busy, setBusy] = useState<number | null>(null);
  const load = () => api<RefundRow[]>('/payments/refunds').then(setRows).catch((e) => message.error(errMsg(e, 'Không tải được danh sách hoàn tiền')));
  useEffect(() => {
    load();
  }, []);
  const act = async (r: RefundRow, kind: 'done' | 'retry', note?: string) => {
    setBusy(r.id);
    try {
      const x = await api<{ status: RefundStatus; lastError: string | null }>(`/payments/refunds/${r.id}/${kind}`, { method: 'POST', body: kind === 'done' ? { note } : undefined });
      if (x.status === 'SUCCESS') message.success(`Đã hoàn ${money(r.amount)} cho đơn ${r.booking.code}`);
      else message.warning(`Cổng vẫn chưa nhận lệnh hoàn: ${x.lastError ?? ''}`);
      load();
    } catch (e) {
      message.error(errMsg(e, 'Không cập nhật được'));
    } finally {
      setBusy(null);
    }
  };
  if (!rows?.length) return null;
  const todo = rows.filter((r) => NEED_ACTION.includes(r.status));
  const shown = view === 'todo' ? todo : rows.filter((r) => r.status === view);
  return (
    <section className="card" style={{ marginBottom: 16 }} aria-label="Hoàn tiền">
      <div className="toolbar" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Hoàn tiền</h3>
        <Segmented<RefundView>
          value={view}
          onChange={setView}
          options={[
            { value: 'todo', label: `Cần xử lý (${todo.length})` },
            { value: 'PENDING', label: 'Đang gửi cổng' },
            { value: 'SUCCESS', label: 'Đã hoàn' },
          ]}
        />
      </div>
      <Table
        size="small"
        rowKey="id"
        pagination={shown.length > 10 ? { pageSize: 10 } : false}
        dataSource={shown}
        scroll={{ x: true }}
        locale={{ emptyText: view === 'todo' ? 'Không có khoản nào cần trả tay' : 'Không có' }}
        columns={[
          { title: 'Đơn', render: (_, r) => r.booking.code },
          { title: 'Khách', render: (_, r) => `${r.booking.contactName} · ${r.booking.contactPhone}` },
          { title: 'Lý do', render: (_, r) => REFUND_REASON[r.reason] },
          { title: 'Trả qua', render: (_, r) => PROVIDER[r.payment.provider] ?? r.payment.provider },
          { title: 'Số tiền', dataIndex: 'amount', render: money, align: 'right' },
          {
            title: 'Trạng thái',
            render: (_, r) => (
              <>
                <Tag color={REFUND_STATUS[r.status].color}>{REFUND_STATUS[r.status].label}</Tag>
                {r.status === 'FAILED' && r.lastError && <div className="muted small">{r.lastError}</div>}
                {r.status === 'PENDING' && r.attempts > 0 && <div className="muted small">Đã thử {r.attempts} lần{r.lastError ? `: ${r.lastError}` : ''}</div>}
                {r.status === 'SUCCESS' && (
                  <div className="muted small">
                    {r.processedAt ? fmtDateTime(r.processedAt) : ''}
                    {r.processedBy ? ` · ${r.processedBy.fullName}` : ''}
                    {r.providerRef ? ` · ${r.providerRef}` : ''}
                  </div>
                )}
              </>
            ),
          },
          {
            title: '',
            render: (_, r) =>
              NEED_ACTION.includes(r.status) && (
                <span className="row-actions">
                  {r.status === 'FAILED' && user?.role === 'ADMIN' && (
                    <button className="btn-outline" disabled={busy === r.id} onClick={() => act(r, 'retry')}>
                      Thử lại
                    </button>
                  )}
                  <ManualRefundButton row={r} disabled={busy === r.id} onDone={(note) => act(r, 'done', note)} />
                </span>
              ),
          },
        ]}
      />
    </section>
  );
}

/** Xác nhận đã tự trả tiền, kèm ghi chú (số giao dịch chuyển khoản, trả tại quầy…) */
function ManualRefundButton({ row, disabled, onDone }: { row: RefundRow; disabled: boolean; onDone: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  return (
    <>
      <button className="btn-outline" disabled={disabled} onClick={() => setOpen(true)}>
        Đã trả tay
      </button>
      <Modal
        open={open}
        title={`Đã trả ${money(row.amount)} cho đơn ${row.booking.code}?`}
        okText="Xác nhận đã trả"
        cancelText="Chưa"
        onCancel={() => setOpen(false)}
        onOk={() => {
          setOpen(false);
          onDone(note);
        }}
      >
        <p>Chỉ xác nhận sau khi tiền đã tới tay khách.</p>
        <Input maxLength={200} placeholder="Ghi chú: mã giao dịch chuyển khoản, trả tại quầy…" value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
    </>
  );
}

interface PaymentRow {
  id: number;
  provider: string;
  txnRef: string;
  amount: number;
  status: string;
  paidAt: string | null;
  createdAt: string;
}

/** Danh sách bên trái, chi tiết bên phải. Màn hẹp: chi tiết mở thành khung trượt. */
function Split({ title, open, onClose, hint, children, list }: { title: string; open: boolean; onClose: () => void; hint: string; children: ReactNode; list: ReactNode }) {
  const wide = Grid.useBreakpoint().xxl;
  return (
    <div className={wide ? 'split' : undefined}>
      <div className="split-list">{list}</div>
      {wide ? (
        <aside className="card split-detail" aria-label={title}>
          {open ? children : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hint} />}
        </aside>
      ) : (
        <Drawer open={open} onClose={onClose} title={title} width="min(100vw, 560px)" destroyOnHidden>
          {children}
        </Drawer>
      )}
    </div>
  );
}

/** Chi tiết đơn: khách, hành khách từng ghế, tiền, lịch sử thanh toán, hủy vé */
function BookingDetail({ b, onChanged }: { b: Booking; onChanged: () => void }) {
  const [full, setFull] = useState(false);
  const [payments, setPayments] = useState<PaymentRow[] | null>(null);
  const [payErr, setPayErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setFull(false);
    setPayments(null);
    setPayErr(null);
    api<PaymentRow[]>(`/admin/bookings/${b.code}/payments`)
      .then((r) => live && setPayments(r))
      .catch((e) => live && setPayErr(errMsg(e, 'Không tải được lịch sử thanh toán')));
    return () => {
      live = false;
    };
  }, [b]);

  const cancel = async () => {
    try {
      const r = await api<Booking>(`/bookings/${b.code}/cancel`, { method: 'POST', body: { fullRefund: full || mustFull } });
      message.success(`Đã hủy ${b.code}${r.refundAmount != null ? `, hoàn ${money(r.refundAmount)}` : ''}`);
      onChanged();
    } catch (e) {
      message.error(errMsg(e, 'Không hủy được'));
    }
  };
  const canCancel = b.status === 'PAID' || b.status === 'PENDING_PAYMENT' || b.status === 'NEEDS_REFUND';
  const checked = b.seats.filter((x) => x.checkedIn).length;
  // Khách đã lên xe: chỉ hủy được khi hoàn 100% (lỗi từ nhà xe)
  const mustFull = b.status === 'PAID' && checked > 0;

  return (
    <div className="detail-pane">
      <div className="dp-head">
        <b>{b.code}</b>
        <Tag color={STATUS[b.status].color}>{STATUS[b.status].label}</Tag>
        <Tag>{channelLabel(b)}</Tag>
        {b.changedFromTripId && <Tag color="blue">Đã đổi chuyến</Tag>}
      </div>
      <h4>Chuyến</h4>
      <p>
        <b>
          {b.trip.originCity} → {b.trip.destinationCity}
        </b>
        <br />
        {fmtDateTime(b.trip.departAt)} · {b.trip.operatorName ? `${b.trip.operatorName} · ` : ''}
        {b.trip.busType} · {b.trip.plateNumber}
        <br />
        Đón: {b.pickupStop.name}
        <br />
        Trả: {b.dropoffStop.name}
      </p>
      <h4>Người liên hệ</h4>
      <p>
        {b.contactName} · {b.contactPhone}
        {b.contactEmail ? ` · ${b.contactEmail}` : ''}
        <br />
        Đặt lúc {fmtDateTime(b.createdAt)}
      </p>
      <h4>
        Hành khách ({b.seats.length}){b.status === 'PAID' && ` · đã lên xe ${checked}/${b.seats.length}`}
      </h4>
      <ul className="dp-list">
        {b.seats.map((x) => (
          <li key={x.seatId}>
            <span>
              <b>{x.code}</b> {x.passengerName ?? b.contactName}
              {x.gender ? ` · ${GENDER[x.gender]}` : ''}
              {x.age != null ? ` · ${x.age} tuổi` : ''}
            </span>
            <span>{money(x.price)}</span>
          </li>
        ))}
        {b.discountAmount > 0 && (
          <li>
            <span>Giảm giá{b.couponCode ? ` (${b.couponCode})` : ''}</span>
            <span>−{money(b.discountAmount)}</span>
          </li>
        )}
        <li className="total">
          <span>Tổng tiền</span>
          <span>{money(b.totalAmount)}</span>
        </li>
        {b.refundAmount != null && (
          <li>
            <span>Đã ghi nhận hoàn</span>
            <span>{money(b.refundAmount)}</span>
          </li>
        )}
      </ul>
      <h4>Lịch sử thanh toán</h4>
      {payErr && <Alert type="error" showIcon message={payErr} />}
      {!payments && !payErr && <Skeleton active paragraph={{ rows: 1 }} title={false} />}
      {payments && !payments.length && <p className="muted">Chưa có giao dịch nào.</p>}
      <ul className="dp-list">
        {payments?.map((p) => (
          <li key={p.id}>
            <span>
              {PROVIDER[p.provider] ?? p.provider} <Tag color={PAYMENT_STATUS[p.status]?.color}>{PAYMENT_STATUS[p.status]?.label ?? p.status}</Tag>
              <small>
                {fmtDateTime(p.paidAt ?? p.createdAt)} · {p.txnRef}
              </small>
            </span>
            <span>{money(p.amount)}</span>
          </li>
        ))}
      </ul>
      {canCancel && (
        <div className="dp-actions">
          {b.status === 'PAID' && (
            <Checkbox checked={full || mustFull} disabled={mustFull} onChange={(e) => setFull(e.target.checked)}>
              {mustFull ? 'Khách đã lên xe: chỉ hủy được khi hoàn 100% (lỗi từ nhà xe)' : 'Hoàn 100% (lỗi từ nhà xe)'}
            </Checkbox>
          )}
          <Popconfirm
            title={`Hủy vé ${b.code}?`}
            description={b.status === 'PENDING_PAYMENT' ? 'Đơn chưa thanh toán, không phải hoàn tiền.' : full || mustFull || b.status === 'NEEDS_REFUND' ? 'Hoàn toàn bộ tiền cho khách.' : 'Hoàn theo chính sách hủy.'}
            okText="Hủy vé"
            cancelText="Không"
            onConfirm={cancel}
          >
            <button className="btn-outline danger">Hủy vé cho khách</button>
          </Popconfirm>
        </div>
      )}
    </div>
  );
}

const SUMMARY: BookingStatus[] = ['PAID', 'PENDING_PAYMENT', 'NEEDS_REFUND', 'CANCELLED', 'EXPIRED'];

export function BookingsPanel() {
  const [params] = useSearchParams(); // mở từ Tổng quan: ?q=mã vé hoặc ?status=...
  const initial = params.get('status') as BookingStatus | null;
  const [text, setText] = useState(params.get('q') ?? '');
  const [f, setF] = useState<{ q: string; status: BookingStatus | ''; channel: string; from: string; to: string }>({
    q: params.get('q') ?? '',
    status: initial && initial in STATUS ? initial : '',
    channel: '',
    from: '',
    to: '',
  });
  const [rows, setRows] = useState<Booking[] | null>(null);
  const [sum, setSum] = useState<{ status: BookingStatus; count: number; amount: number }[]>([]);
  const [code, setCode] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const set = (x: Partial<typeof f>) => setF((old) => ({ ...old, ...x }));

  useEffect(() => {
    let live = true; // đổi bộ lọc liên tục: chỉ nhận kết quả mới nhất
    setRows(null);
    // Ô "kênh" gộp kênh bán và nguồn đơn: WEB/APP là đơn online theo nguồn, COUNTER là tại quầy
    const { channel, ...rest } = f;
    const p = new URLSearchParams(Object.entries(rest).filter(([, v]) => v));
    if (channel === 'COUNTER') p.set('channel', 'COUNTER');
    else if (channel) p.set('source', channel);
    Promise.all([api<Booking[]>(`/bookings?${p}`), api<typeof sum>(`/bookings/summary?${p}`)])
      .then(([list, s]) => {
        if (!live) return;
        setRows(list);
        setSum(s);
        if (f.q && list.length === 1) setCode(list[0].code);
      })
      .catch((e) => {
        if (!live) return;
        setRows([]);
        setSum([]);
        message.error(errMsg(e, 'Không tải được danh sách đơn'));
      });
    return () => {
      live = false;
    };
  }, [f, tick]);

  const open = rows?.find((b) => b.code === code) ?? null;
  const filtered = f.q || f.status || f.channel || f.from;

  return (
    <div>
      <RefundsBox />
      <div className="mini-kpis">
        {SUMMARY.map((k) => {
          const x = sum.find((v) => v.status === k);
          return (
            <button key={k} className={f.status === k ? 'on' : ''} aria-pressed={f.status === k} onClick={() => set({ status: f.status === k ? '' : k })}>
              <span>{STATUS[k].label}</span>
              <b>{(x?.count ?? 0).toLocaleString('vi-VN')}</b>
              <small>{money(x?.amount ?? 0)}</small>
            </button>
          );
        })}
      </div>
      <div className="toolbar">
        <Input.Search id="bk-q" placeholder="Mã vé, số điện thoại hoặc tên" value={text} allowClear onChange={(e) => setText(e.target.value)} onSearch={(v) => set({ q: v.trim() })} style={{ maxWidth: 320 }} enterButton="Tìm" />
        <Select
          id="bk-status"
          value={f.status}
          onChange={(status) => set({ status })}
          style={{ minWidth: 170 }}
          options={[{ value: '', label: 'Mọi trạng thái' }, ...Object.entries(STATUS).map(([value, s]) => ({ value: value as BookingStatus, label: s.label }))]}
        />
        <Select
          id="bk-channel"
          value={f.channel}
          onChange={(channel) => set({ channel })}
          style={{ minWidth: 130 }}
          options={[
            { value: '', label: 'Mọi kênh' },
            { value: 'WEB', label: 'Website' },
            { value: 'APP', label: 'Ứng dụng' },
            { value: 'COUNTER', label: 'Tại quầy' },
          ]}
        />
        <DatePicker.RangePicker
          id="bk-range"
          format="DD/MM/YYYY"
          placeholder={['Đặt từ ngày', 'Đến ngày']}
          value={f.from && f.to ? [dayjs(f.from), dayjs(f.to)] : null}
          onChange={(v) => set({ from: v?.[0]?.format('YYYY-MM-DD') ?? '', to: v?.[1]?.format('YYYY-MM-DD') ?? '' })}
        />
        {filtered && (
          <button
            className="btn-ghost"
            onClick={() => {
              setText('');
              setF({ q: '', status: '', channel: '', from: '', to: '' });
            }}
          >
            Xóa bộ lọc
          </button>
        )}
      </div>
      <Split
        title={`Đơn ${open?.code ?? ''}`}
        open={!!open}
        onClose={() => setCode(null)}
        hint="Chọn một đơn để xem chi tiết"
        list={
          <>
            <Table
              size="small"
              rowKey="code"
              loading={!rows}
              dataSource={rows ?? []}
              scroll={{ x: true }}
              rowClassName={(b) => (b.code === code ? 'row-on' : '')}
              onRow={(b) => ({ onClick: () => setCode(b.code), style: { cursor: 'pointer' } })}
              columns={[
                {
                  title: 'Mã vé',
                  dataIndex: 'code',
                  render: (v: string) => (
                    <button className="link-btn" onClick={() => setCode(v)} aria-label={`Xem đơn ${v}`}>
                      {v}
                    </button>
                  ),
                },
                { title: 'Khách', render: (_, b) => `${b.contactName} · ${b.contactPhone}` },
                { title: 'Chuyến', render: (_, b) => `${fmtDateTime(b.trip.departAt)} · ${b.trip.originCity} → ${b.trip.destinationCity}` },
                { title: 'Ghế', render: (_, b) => b.seats.map((s) => s.code).join(', ') },
                { title: 'Tiền', dataIndex: 'totalAmount', render: money, align: 'right', sorter: (a, b) => a.totalAmount - b.totalAmount },
                { title: 'Trạng thái', dataIndex: 'status', render: (v: BookingStatus) => <Tag color={STATUS[v].color}>{STATUS[v].label}</Tag> },
              ]}
            />
            {rows?.length === 200 && <p className="hint">Chỉ hiện 200 đơn mới nhất. Hãy lọc thêm để tìm đơn cũ hơn.</p>}
          </>
        }
      >
        {open && <BookingDetail b={open} onChanged={() => setTick((n) => n + 1)} />}
      </Split>
    </div>
  );
}

// ======================= Người dùng (F29) =======================

interface AdminUser {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  role: Role;
  isLocked: boolean;
  /** Khách tự xóa tài khoản */
  deletedAt: string | null;
  createdAt: string;
  _count: { bookings: number };
}
interface UserDetail extends Omit<AdminUser, '_count'> {
  emailVerifiedAt: string | null;
  bookings: number;
  paid: number;
  cancelled: number;
  spent: number;
  openSupport: number;
  recent: { code: string; status: BookingStatus; totalAmount: number; createdAt: string; departAt: string; route: string }[];
}

const ROLE_LABEL: Record<Role, string> = { CUSTOMER: 'Khách hàng', STAFF: 'Nhân viên', ADMIN: 'Quản trị' };

export function UsersPanel() {
  const { user: me } = useAuth();
  const [params] = useSearchParams(); // mở từ ô tìm kiếm: ?q=email
  const [q, setQ] = useState(params.get('q') ?? '');
  const [role, setRole] = useState<Role | ''>('');
  const [locked, setLocked] = useState(false);
  const [rows, setRows] = useState<AdminUser[] | null>(null);
  const [id, setId] = useState<number | null>(null);
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () =>
    api<AdminUser[]>(`/admin/users?q=${encodeURIComponent(q)}`)
      .then(setRows)
      .catch((e) => {
        setRows([]);
        message.error(errMsg(e, 'Không tải được danh sách người dùng'));
      });
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (id == null) return;
    let live = true;
    setErr(null);
    setDetail((d) => (d?.id === id ? d : null));
    api<UserDetail>(`/admin/users/${id}`)
      .then((r) => live && setDetail(r))
      .catch((e) => live && setErr(errMsg(e, 'Không tải được thông tin tài khoản')));
    return () => {
      live = false;
    };
  }, [id, rows]);

  const update = async (u: AdminUser, body: { role?: Role; isLocked?: boolean }) => {
    try {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body });
      message.success('Đã cập nhật');
      load();
    } catch (e) {
      message.error(errMsg(e, 'Không cập nhật được'));
    }
  };
  const all = rows ?? [];
  const shown = all.filter((u) => (!role || u.role === role) && (!locked || u.isLocked));
  const cur = all.find((u) => u.id === id) ?? null;

  return (
    <div>
      <div className="mini-kpis">
        {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
          <button key={r} className={role === r ? 'on' : ''} aria-pressed={role === r} onClick={() => setRole(role === r ? '' : r)}>
            <span>{ROLE_LABEL[r]}</span>
            <b>{all.filter((u) => u.role === r).length}</b>
          </button>
        ))}
        <button className={locked ? 'on' : ''} aria-pressed={locked} onClick={() => setLocked(!locked)}>
          <span>Đang bị khóa</span>
          <b>{all.filter((u) => u.isLocked).length}</b>
        </button>
      </div>
      <div className="toolbar">
        <Input.Search id="u-q" placeholder="Tên, email hoặc số điện thoại" value={q} onChange={(e) => setQ(e.target.value)} onSearch={load} style={{ maxWidth: 340 }} enterButton="Tìm" />
      </div>
      <Split
        title={cur?.fullName ?? 'Tài khoản'}
        open={!!cur}
        onClose={() => setId(null)}
        hint="Chọn một tài khoản để xem chi tiết"
        list={
          <Table
            size="small"
            rowKey="id"
            loading={!rows}
            dataSource={shown}
            scroll={{ x: true }}
            rowClassName={(u) => (u.id === id ? 'row-on' : '')}
            columns={[
              {
                title: 'Họ tên',
                dataIndex: 'fullName',
                render: (v: string, u) => (
                  <button className="link-btn" onClick={() => setId(u.id)} aria-label={`Xem tài khoản ${v}`}>
                    {v}
                  </button>
                ),
              },
              { title: 'Email', dataIndex: 'email' },
              { title: 'SĐT', dataIndex: 'phone' },
              { title: 'Số đơn', render: (_, u) => u._count.bookings, align: 'right', sorter: (a, b) => a._count.bookings - b._count.bookings },
              {
                title: 'Vai trò',
                dataIndex: 'role',
                render: (v: Role, u) => (
                  <Select
                    size="small"
                    value={v}
                    disabled={u.id === me?.id}
                    onChange={(x) => update(u, { role: x })}
                    style={{ width: 130 }}
                    aria-label={`Vai trò của ${u.fullName}`}
                    options={(Object.keys(ROLE_LABEL) as Role[]).map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
                  />
                ),
              },
              {
                title: 'Khóa',
                dataIndex: 'isLocked',
                render: (v: boolean, u) =>
                  u.deletedAt ? (
                    <Tag>Đã xóa</Tag>
                  ) : (
                    <Switch size="small" checked={v} disabled={u.id === me?.id} onChange={(x) => update(u, { isLocked: x })} aria-label={`Khóa tài khoản ${u.fullName}`} />
                  ),
              },
            ]}
          />
        }
      >
        {err && <Alert type="error" showIcon message={err} />}
        {!err && (!detail || detail.id !== id) && <Skeleton active />}
        {detail && detail.id === id && (
          <div className="detail-pane">
            <div className="dp-head">
              <b>{detail.fullName}</b>
              <Tag>{ROLE_LABEL[detail.role]}</Tag>
              {detail.deletedAt ? <Tag>Đã xóa {fmtDay(detail.deletedAt)}</Tag> : detail.isLocked && <Tag color="red">Đang bị khóa</Tag>}
            </div>
            <p>
              {detail.email} <Tag color={detail.emailVerifiedAt ? 'green' : 'gold'}>{detail.emailVerifiedAt ? 'Email đã xác minh' : 'Email chưa xác minh'}</Tag>
              <br />
              {detail.phone || 'Chưa có số điện thoại'}
              <br />
              Tạo tài khoản ngày {fmtDay(detail.createdAt)}
            </p>
            <div className="dp-stats">
              <span>
                <b>{money(detail.spent)}</b>Đã chi (không gồm đơn hủy)
              </span>
              <span>
                <b>{detail.bookings}</b>Tổng số đơn
              </span>
              <span>
                <b>{detail.paid}</b>Đã thanh toán
              </span>
              <span>
                <b>{detail.cancelled}</b>Đã hủy
              </span>
            </div>
            {detail.openSupport > 0 && <Alert type="warning" showIcon message={`Có ${detail.openSupport} yêu cầu hỗ trợ chưa trả lời`} />}
            <h4>Đơn gần đây</h4>
            {!detail.recent.length && <p className="muted">Chưa có đơn nào.</p>}
            <ul className="dp-list">
              {detail.recent.map((x) => (
                <li key={x.code}>
                  <span>
                    <Link to={`?muc=ve&q=${x.code}`}>{x.code}</Link> <Tag color={STATUS[x.status].color}>{STATUS[x.status].label}</Tag>
                    <small>
                      {fmtDateTime(x.departAt)} · {x.route}
                    </small>
                  </span>
                  <span>{money(x.totalAmount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Split>
    </div>
  );
}

// ======================= Mã giảm giá (F31) =======================

interface Coupon {
  id: number;
  code: string;
  description: string | null;
  percent: number | null;
  amount: number | null;
  maxDiscount: number | null;
  minOrder: number;
  usageLimit: number | null;
  usedCount: number;
  validFrom: string;
  validTo: string;
  isActive: boolean;
}

export function CouponsPanel() {
  const [rows, setRows] = useState<Coupon[]>([]);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [form] = Form.useForm();
  const load = () => api<Coupon[]>('/admin/coupons').then(setRows).catch(() => undefined);
  useEffect(() => {
    load();
  }, []);

  const toggle = async (c: Coupon, isActive: boolean) => {
    try {
      await api(`/admin/coupons/${c.id}`, { method: 'PATCH', body: { isActive } });
      load();
    } catch (e) {
      message.error(errMsg(e, 'Không cập nhật được'));
    }
  };

  const add = async (v: { code: string; description?: string; value: number; maxDiscount?: number; minOrder?: number; usageLimit?: number; range: [Dayjs, Dayjs] }) => {
    try {
      await api('/admin/coupons', {
        method: 'POST',
        body: {
          code: v.code.trim().toUpperCase(),
          description: v.description || undefined,
          percent: kind === 'percent' ? v.value : undefined,
          amount: kind === 'amount' ? v.value : undefined,
          maxDiscount: kind === 'percent' ? v.maxDiscount ?? undefined : undefined,
          minOrder: v.minOrder ?? 0,
          usageLimit: v.usageLimit ?? undefined,
          validFrom: v.range[0].startOf('day').toISOString(),
          validTo: v.range[1].endOf('day').toISOString(),
        },
      });
      setAdding(false);
      form.resetFields();
      load();
      message.success('Đã tạo mã giảm giá');
    } catch (e) {
      message.error(errMsg(e, 'Không tạo được mã'));
    }
  };

  const now = new Date().toISOString();
  const soon = new Date(Date.now() + 7 * 864e5).toISOString();
  const usedUp = (c: Coupon) => c.usageLimit != null && c.usedCount >= c.usageLimit;
  const live = rows.filter((c) => c.isActive && c.validFrom <= now && c.validTo >= now && !usedUp(c));
  return (
    <div>
      <div className="mini-kpis">
        <div>
          <span>Đang dùng được</span>
          <b>{live.length}</b>
        </div>
        <div>
          <span>Hết hạn trong 7 ngày tới</span>
          <b>{live.filter((c) => c.validTo <= soon).length}</b>
        </div>
        <div>
          <span>Đã hết lượt</span>
          <b>{rows.filter(usedUp).length}</b>
        </div>
        <div>
          <span>Lượt đang được tính</span>
          <b>{rows.reduce((n, c) => n + c.usedCount, 0)}</b>
        </div>
      </div>
      <div className="toolbar">
        <button className="btn-primary" onClick={() => setAdding(true)}>
          Tạo mã giảm giá
        </button>
      </div>
      <Table
        size="small"
        rowKey="id"
        dataSource={rows}
        pagination={false}
        scroll={{ x: true }}
        columns={[
          { title: 'Mã', dataIndex: 'code', render: (v) => <b>{v}</b> },
          { title: 'Giảm', render: (_, c) => (c.percent ? `${c.percent}%${c.maxDiscount ? ` (tối đa ${money(c.maxDiscount)})` : ''}` : money(c.amount ?? 0)) },
          { title: 'Đơn tối thiểu', dataIndex: 'minOrder', render: money, align: 'right' },
          { title: 'Đã dùng', render: (_, c) => `${c.usedCount}${c.usageLimit ? `/${c.usageLimit}` : ''}`, align: 'right' },
          { title: 'Hiệu lực', render: (_, c) => `${fmtDay(c.validFrom)} – ${fmtDay(c.validTo)}` },
          { title: 'Tình trạng', render: (_, c) => (c.validTo < now ? <Tag>Hết hạn</Tag> : c.validFrom > now ? <Tag color="blue">Chưa tới ngày</Tag> : <Tag color="green">Trong hạn</Tag>) },
          { title: 'Bật', dataIndex: 'isActive', render: (v, c) => <Switch size="small" checked={v} onChange={(x) => toggle(c, x)} aria-label={`Bật tắt mã ${c.code}`} /> },
        ]}
      />
      <Modal open={adding} title="Tạo mã giảm giá" onCancel={() => setAdding(false)} onOk={() => form.submit()} okText="Tạo" cancelText="Hủy" forceRender>
        <Form form={form} layout="vertical" onFinish={add} requiredMark={false} initialValues={{ range: [dayjs(), dayjs().add(30, 'day')], minOrder: 0 }}>
          <Form.Item name="code" label="Mã (chữ in hoa, số)" rules={[{ required: true, pattern: /^[A-Za-z0-9]{3,20}$/, message: '3–20 ký tự chữ hoặc số' }]}>
            <Input id="cp-code" />
          </Form.Item>
          <Form.Item name="description" label="Mô tả">
            <Input id="cp-desc" />
          </Form.Item>
          <Segmented value={kind} onChange={(v) => setKind(v as typeof kind)} options={[{ value: 'percent', label: 'Giảm theo %' }, { value: 'amount', label: 'Giảm số tiền' }]} style={{ marginBottom: 12 }} />
          <div className="two-col">
            <Form.Item name="value" label={kind === 'percent' ? 'Phần trăm giảm' : 'Số tiền giảm (đ)'} rules={[{ required: true, message: 'Nhập mức giảm' }]}>
              <InputNumber id="cp-value" min={kind === 'percent' ? 1 : 1000} max={kind === 'percent' ? 100 : undefined} style={{ width: '100%' }} />
            </Form.Item>
            {kind === 'percent' && (
              <Form.Item name="maxDiscount" label="Giảm tối đa (đ)">
                <InputNumber id="cp-max" min={0} step={10000} style={{ width: '100%' }} />
              </Form.Item>
            )}
            <Form.Item name="minOrder" label="Đơn tối thiểu (đ)">
              <InputNumber id="cp-min" min={0} step={10000} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="usageLimit" label="Số lượt dùng tối đa">
              <InputNumber id="cp-limit" min={1} style={{ width: '100%' }} />
            </Form.Item>
          </div>
          <Form.Item name="range" label="Thời gian hiệu lực" rules={[{ required: true }]}>
            <DatePicker.RangePicker id="cp-range" format="DD/MM/YYYY" style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

// ======================= Tri thức chatbot & lịch sử chat (F32) =======================

interface KbDoc {
  id: number;
  title: string;
  content: string;
  updatedAt: string;
}

export function KbPanel() {
  const [rows, setRows] = useState<KbDoc[]>([]);
  const [editing, setEditing] = useState<Partial<KbDoc> | null>(null);
  const [form] = Form.useForm();
  const load = () => api<KbDoc[]>('/admin/kb').then(setRows).catch(() => undefined);
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (editing) form.setFieldsValue({ title: editing.title, content: editing.content });
    else form.resetFields();
  }, [editing]);

  const save = async (v: { title: string; content: string }) => {
    try {
      if (editing?.id) await api(`/admin/kb/${editing.id}`, { method: 'PATCH', body: v });
      else await api('/admin/kb', { method: 'POST', body: v });
      setEditing(null);
      load();
      message.success('Đã lưu. Chatbot dùng nội dung mới ngay ở câu hỏi tiếp theo.');
    } catch (e) {
      message.error(errMsg(e, 'Không lưu được'));
    }
  };
  const del = async (id: number) => {
    try {
      await api(`/admin/kb/${id}`, { method: 'DELETE' });
      load();
    } catch (e) {
      message.error(errMsg(e, 'Không xóa được'));
    }
  };

  return (
    <div>
      <p className="hint">Chatbot tra cứu các tài liệu này khi khách hỏi về chính sách, hành lý, đổi trả… Sửa ở đây thì câu trả lời đổi theo, không cần sửa code.</p>
      <div className="toolbar">
        <button className="btn-primary" onClick={() => setEditing({})}>
          Thêm tài liệu
        </button>
      </div>
      {rows.map((d) => (
        <section key={d.id} className="card kb-item">
          <div className="page-head">
            <h3>{d.title}</h3>
            <span className="row-actions">
              <button className="btn-ghost" onClick={() => setEditing(d)}>
                Sửa
              </button>
              <Popconfirm title="Xóa tài liệu này?" okText="Xóa" cancelText="Không" onConfirm={() => del(d.id)}>
                <button className="btn-ghost danger">Xóa</button>
              </Popconfirm>
            </span>
          </div>
          <p>{d.content}</p>
          <small className="muted">Cập nhật {fmtDateTime(d.updatedAt)}</small>
        </section>
      ))}
      <Modal open={!!editing} title={editing?.id ? 'Sửa tài liệu' : 'Thêm tài liệu'} onCancel={() => setEditing(null)} onOk={() => form.submit()} okText="Lưu" cancelText="Hủy" width={640} forceRender>
        <Form form={form} layout="vertical" onFinish={save} requiredMark={false}>
          <Form.Item name="title" label="Tiêu đề" rules={[{ required: true, min: 2 }]}>
            <Input id="kb-title" />
          </Form.Item>
          <Form.Item name="content" label="Nội dung" rules={[{ required: true, min: 2 }]}>
            <Input.TextArea id="kb-content" rows={6} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

interface ChatSession {
  id: string;
  startedAt: string;
  user: string;
  count: number;
  messages: { id: number; role: string; content: string; createdAt: string }[];
}

export function ChatsPanel() {
  const [rows, setRows] = useState<ChatSession[]>([]);
  useEffect(() => {
    api<ChatSession[]>('/admin/chats').then(setRows).catch(() => undefined);
  }, []);
  return (
    <Table
      size="small"
      rowKey="id"
      dataSource={rows}
      scroll={{ x: true }}
      expandable={{
        expandedRowRender: (s) => (
          <div className="chat-log">
            {s.messages.map((m) => (
              <div key={m.id} className={`msg ${m.role === 'user' ? 'user' : 'bot'}`}>
                <div className="msg-text">{m.content}</div>
              </div>
            ))}
          </div>
        ),
      }}
      columns={[
        { title: 'Bắt đầu', dataIndex: 'startedAt', render: fmtDateTime },
        { title: 'Người dùng', dataIndex: 'user' },
        { title: 'Số tin', dataIndex: 'count', align: 'right' },
        { title: 'Câu hỏi đầu', render: (_, s) => s.messages.find((m) => m.role === 'user')?.content ?? '' },
      ]}
    />
  );
}

// ======================= Hỗ trợ khách (F34) =======================

export function SupportPanel() {
  const [status, setStatus] = useState<'' | SupportItem['status']>('OPEN');
  const [rows, setRows] = useState<SupportItem[] | null>(null);
  const [replying, setReplying] = useState<SupportItem | null>(null);
  const [text, setText] = useState('');
  const [close, setClose] = useState(false);
  const load = () => {
    setRows(null);
    api<SupportItem[]>(`/admin/support${status ? `?status=${status}` : ''}`).then(setRows).catch(() => setRows([]));
  };
  useEffect(load, [status]);

  const send = async () => {
    if (!replying) return;
    try {
      await api(`/admin/support/${replying.id}/reply`, { method: 'POST', body: { reply: text, close } });
      setReplying(null);
      setText('');
      load();
      message.success('Đã trả lời, khách nhận email.');
    } catch (e) {
      message.error(errMsg(e, 'Không gửi được'));
    }
  };

  return (
    <div>
      <div className="toolbar">
        <Segmented
          value={status}
          onChange={(v) => setStatus(v as typeof status)}
          options={[
            { value: 'OPEN', label: 'Chờ xử lý' },
            { value: 'ANSWERED', label: 'Đã trả lời' },
            { value: 'CLOSED', label: 'Đã đóng' },
            { value: '', label: 'Tất cả' },
          ]}
        />
      </div>
      <Table
        size="small"
        rowKey="id"
        loading={!rows}
        dataSource={rows ?? []}
        scroll={{ x: true }}
        columns={[
          { title: 'Thời gian', dataIndex: 'createdAt', render: fmtDateTime },
          { title: 'Loại', dataIndex: 'type', render: (v: SupportItem['type']) => <Tag color={v === 'COMPLAINT' ? 'volcano' : v === 'HANDOFF' ? 'purple' : undefined}>{SUPPORT_TYPE[v]}</Tag> },
          { title: 'Khách', render: (_, s) => s.user?.fullName ?? s.contactPhone ?? 'Khách' },
          { title: 'Tiêu đề', dataIndex: 'subject' },
          { title: 'Nội dung', dataIndex: 'message', ellipsis: true },
          { title: 'Vé', dataIndex: 'bookingCode' },
          { title: 'Trạng thái', dataIndex: 'status', render: (v: SupportItem['status']) => <Tag color={SUPPORT_STATUS[v].color}>{SUPPORT_STATUS[v].label}</Tag> },
          {
            title: '',
            render: (_, s) => (
              <button className="btn-ghost" onClick={() => { setReplying(s); setText(s.reply ?? ''); }}>
                {s.reply ? 'Xem / sửa' : 'Trả lời'}
              </button>
            ),
          },
        ]}
      />
      <Modal open={!!replying} title={`Trả lời: ${replying?.subject ?? ''}`} onCancel={() => setReplying(null)} onOk={send} okText="Gửi trả lời" cancelText="Hủy" okButtonProps={{ disabled: text.trim().length < 2 }}>
        {replying && (
          <>
            <Alert type="info" message={replying.message} description={replying.chatSessionId ? 'Yêu cầu từ chatbot – xem đoạn chat ở mục Lịch sử chat.' : undefined} style={{ marginBottom: 12 }} />
            <Input.TextArea id="sup-reply" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Nội dung trả lời gửi cho khách" />
            <Checkbox checked={close} onChange={(e) => setClose(e.target.checked)} style={{ marginTop: 8 }}>
              Đóng yêu cầu sau khi trả lời
            </Checkbox>
          </>
        )}
      </Modal>
    </div>
  );
}

// ======================= Nhật ký & hộp thư (F35) =======================

interface Audit {
  id: number;
  method: string;
  path: string;
  status: number;
  detail: unknown;
  createdAt: string;
  user: { fullName: string; role: Role } | null;
}

export function AuditPanel() {
  const [rows, setRows] = useState<Audit[]>([]);
  useEffect(() => {
    api<Audit[]>('/admin/audit-logs').then(setRows).catch(() => undefined);
  }, []);
  return (
    <>
      <p className="hint">Mọi thao tác thay đổi dữ liệu của nhân viên và quản trị viên được ghi lại (mật khẩu, token đã được che).</p>
      <Table
        size="small"
        rowKey="id"
        dataSource={rows}
        scroll={{ x: true }}
        columns={[
          { title: 'Thời gian', dataIndex: 'createdAt', render: fmtDateTime, width: 150 },
          { title: 'Người làm', render: (_, a) => (a.user ? `${a.user.fullName} (${a.user.role === 'ADMIN' ? 'QT' : 'NV'})` : '—') },
          { title: 'Thao tác', render: (_, a) => <code>{a.method} {a.path.replace(/^\/api/, '')}</code> },
          { title: 'Kết quả', dataIndex: 'status', render: (v: number) => <Tag color={v < 400 ? 'green' : 'red'}>{v}</Tag> },
          { title: 'Chi tiết', dataIndex: 'detail', render: (v) => (v ? <code className="detail">{JSON.stringify(v)}</code> : '') },
        ]}
      />
    </>
  );
}

interface Mail {
  id: number;
  to: string;
  subject: string;
  html: string;
  via: string;
  createdAt: string;
}

export function MailsPanel() {
  const [rows, setRows] = useState<Mail[]>([]);
  const [open, setOpen] = useState<Mail | null>(null);
  useEffect(() => {
    api<Mail[]>('/admin/mails').then(setRows).catch(() => undefined);
  }, []);
  return (
    <>
      <p className="hint">Bản xem trước chưa có máy chủ mail (SMTP) nên email được lưu ở đây. Khi điền SMTP vào .env, email gửi thật và vẫn được ghi lại.</p>
      <Table
        size="small"
        rowKey="id"
        dataSource={rows}
        scroll={{ x: true }}
        onRow={(m) => ({ onClick: () => setOpen(m), style: { cursor: 'pointer' } })}
        columns={[
          { title: 'Thời gian', dataIndex: 'createdAt', render: fmtDateTime, width: 150 },
          { title: 'Người nhận', dataIndex: 'to' },
          { title: 'Tiêu đề', dataIndex: 'subject' },
          { title: 'Cách gửi', dataIndex: 'via', render: (v) => <Tag>{v === 'OUTBOX' ? 'Hộp thư thử' : v}</Tag> },
        ]}
      />
      <Modal open={!!open} footer={null} onCancel={() => setOpen(null)} width={640} title={open?.subject}>
        {open && <iframe title="Nội dung email" className="mail-frame" srcDoc={open.html} sandbox="" />}
      </Modal>
    </>
  );
}
