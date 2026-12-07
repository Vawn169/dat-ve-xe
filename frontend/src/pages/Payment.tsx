import { BankOutlined, CheckCircleFilled, CopyOutlined, CreditCardOutlined, ExperimentOutlined, GlobalOutlined, LockOutlined, QrcodeOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Skeleton, Tag } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api';
import { BookingSteps } from '../components/BookingSteps';
import { TicketQr } from '../components/TicketCard';
import { duration, fmtDate, fmtDateTime, fmtTime, money } from '../format';
import { message } from '../notify';
import type { Booking } from '../types';

interface Methods {
  gateway: string;
  bank: { bankName: string } | null;
}
interface BankPay {
  method: 'bank';
  txnRef: string;
  amount: number;
  expiresAt: string;
  bank: { bankName: string; accountNo: string; accountName: string };
  content: string;
  qr: string;
}
interface GatewayPay {
  method: 'gateway';
  txnRef: string;
  amount: number;
  paymentUrl: string;
  provider: string;
}
type Option = { key: string; icon: ReactNode; title: string; text: string; bankCode?: 'VNPAYQR' | 'VNBANK' | 'INTCARD'; kind: 'vnpay' | 'bank' | 'mock' };

/** Cổng giả lập chỉ hiện khi chạy kiểm thử trên máy (VITE_MOCK_PAYMENT=true), khách không thấy */
const SHOW_MOCK = import.meta.env.VITE_MOCK_PAYMENT === 'true';

function options(m: Methods): Option[] {
  const out: Option[] = [];
  if (m.gateway === 'vnpay') {
    out.push(
      { key: 'vnpay-qr', kind: 'vnpay', bankCode: 'VNPAYQR', icon: <QrcodeOutlined />, title: 'VNPay – quét mã QR', text: 'Mở app ngân hàng hoặc ví hỗ trợ VNPay-QR để quét' },
      { key: 'vnpay-atm', kind: 'vnpay', bankCode: 'VNBANK', icon: <CreditCardOutlined />, title: 'Thẻ ATM nội địa / Internet Banking', text: 'Qua cổng VNPay' },
      { key: 'vnpay-card', kind: 'vnpay', bankCode: 'INTCARD', icon: <GlobalOutlined />, title: 'Thẻ quốc tế Visa / Mastercard / JCB', text: 'Qua cổng VNPay' },
    );
  }
  if (m.bank) out.push({ key: 'bank', kind: 'bank', icon: <BankOutlined />, title: 'Chuyển khoản QR ngân hàng', text: `Chuyển thẳng vào tài khoản ${m.bank.bankName} của nhà xe, nhân viên xác nhận rồi gửi vé` });
  if (m.gateway === 'mock' && SHOW_MOCK) out.push({ key: 'mock', kind: 'mock', icon: <ExperimentOutlined />, title: 'Cổng thanh toán giả lập', text: 'Chỉ hiện khi chạy kiểm thử trên máy' });
  return out;
}

/** Trang chọn cách thanh toán cho một đơn (?code=). VNPay chuyển sang trang của VNPay; chuyển khoản hiện mã VietQR. */
export function Payment() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const code = params.get('code') ?? '';
  const [methods, setMethods] = useState<Methods | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'paying' | 'paid' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [bank, setBank] = useState<BankPay | null>(null);
  const [mock, setMock] = useState<GatewayPay | null>(null);

  useEffect(() => {
    api<Methods>('/payments/methods')
      .then((m) => {
        setMethods(m);
        setChoice(options(m)[0]?.key ?? null);
      })
      .catch(() => setError('Không tải được các cách thanh toán'));
  }, []);

  // Thông tin đơn để hiện tóm tắt (cần đăng nhập)
  useEffect(() => {
    api<Booking[]>('/bookings/me')
      .then((bs) => setBooking(bs.find((b) => b.code === code) ?? null))
      .catch(() => undefined);
  }, [code, state]);

  const amount = booking?.totalAmount ?? bank?.amount ?? mock?.amount ?? 0;
  const opts = methods ? options(methods) : [];
  const picked = opts.find((o) => o.key === choice);

  const start = async () => {
    if (!picked) return;
    setState('paying');
    setError(null);
    try {
      if (picked.kind === 'bank') {
        setBank(await api<BankPay>('/payments', { method: 'POST', body: { bookingCode: code, method: 'bank' } }));
        setState('idle');
        return;
      }
      const p = await api<GatewayPay>('/payments', { method: 'POST', body: { bookingCode: code, method: 'gateway', bankCode: picked.bankCode } });
      if (picked.kind === 'vnpay') {
        window.location.href = p.paymentUrl;
        return;
      }
      setMock(p);
      setState('idle');
    } catch (e) {
      setState('idle');
      setError(e instanceof ApiError ? e.message : 'Có lỗi xảy ra');
    }
  };

  const mockPay = async (result: 'success' | 'fail') => {
    if (!mock) return;
    setState('paying');
    setError(null);
    try {
      const r = await api<{ bookingStatus?: string; paymentStatus: string }>(`/payments/mock/pay?${new URLSearchParams({ txnRef: mock.txnRef, amount: String(mock.amount), result })}`);
      if (r.paymentStatus === 'REFUND_DUE') {
        setState('failed');
        setError('Đã nhận tiền nhưng đơn đã hủy hoặc đã được thanh toán trước đó. Khoản này sẽ được hoàn lại đầy đủ, bạn không cần thanh toán lại.');
      } else if (r.bookingStatus === 'PAID') setState('paid');
      else if (r.bookingStatus === 'NEEDS_REFUND') {
        setState('failed');
        setError('Thanh toán xong nhưng ghế không còn. Đơn đã chuyển sang chờ hoàn tiền.');
      } else setState('failed');
    } catch (e) {
      setState('idle');
      setError(e instanceof ApiError ? e.message : 'Có lỗi xảy ra');
    }
  };

  const copy = (text: string, what: string) =>
    navigator.clipboard?.writeText(text).then(
      () => message.success(`Đã chép ${what}`),
      () => undefined,
    );

  if (state === 'paid') {
    return (
      <div className="container section pay-success">
        <div className="ps-head">
          <span className="ps-check">
            <CheckCircleFilled />
          </span>
          <Tag color="green">
            <SafetyCertificateOutlined /> Đã xác nhận
          </Tag>
          <h1>Đặt vé và thanh toán thành công!</h1>
          <p className="muted">
            Cảm ơn {booking?.contactName ?? 'bạn'}. Vé điện tử đã được gửi tới {booking?.contactEmail ?? 'email của bạn'}.
          </p>
          <div className="ps-code">
            <span>
              <small>Mã đặt vé / mã tra cứu</small>
              <b>{code}</b>
            </span>
            <button className="btn-ghost" onClick={() => copy(code, 'mã vé')}>
              <CopyOutlined /> Sao chép
            </button>
          </div>
        </div>

        <article className="eticket">
          <header>
            <b>{booking ? `${booking.trip.originCity} → ${booking.trip.destinationCity}` : `Đơn ${code}`}</b>
            {booking && (
              <span>
                {booking.trip.operatorName ? `${booking.trip.operatorName} · ` : ""}{booking.trip.busType} · {booking.trip.plateNumber}
              </span>
            )}
          </header>
          <div className="et-body">
            <div className="et-main">
              {booking && (
                <>
                  <div className="et-times">
                    <div>
                      <b>{fmtTime(booking.trip.departAt)}</b>
                      <small>{fmtDate(booking.trip.departAt)}</small>
                      <span>{booking.pickupStop.name}</span>
                    </div>
                    <i>{duration(booking.trip.departAt, booking.trip.arriveAt)}</i>
                    <div className="to">
                      <b>{fmtTime(booking.trip.arriveAt)}</b>
                      <small>{fmtDate(booking.trip.arriveAt)}</small>
                      <span>{booking.dropoffStop.name}</span>
                    </div>
                  </div>
                  <div className="et-pax">
                    {booking.seats.map((s) => (
                      <span key={s.seatId}>
                        <b>{s.code}</b> {s.passengerName ?? booking.contactName}
                      </span>
                    ))}
                  </div>
                </>
              )}
              <div className="et-total">
                <span>Tổng thanh toán</span>
                <b>{money(booking?.totalAmount ?? Number(amount))}</b>
              </div>
            </div>
            <div className="et-qr">
              <small>Mã QR lên xe</small>
              <TicketQr code={code} size={140} />
              <small>Đưa mã này cho nhân viên khi lên xe</small>
            </div>
          </div>
          <footer>Vui lòng có mặt tại điểm đón trước 15 phút để nhân viên đối chiếu số ghế.</footer>
        </article>

        <div className="ps-actions">
          <Link className="btn-primary" to="/ve-cua-toi">
            Xem vé của tôi
          </Link>
          <Link className="btn-outline" to="/">
            Đặt thêm vé
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="container section pay checkout">
      <BookingSteps current={2} />
      <div className="checkout-grid">
        <section className="card pay-box">
          {bank ? (
            <BankPanel bank={bank} copy={copy} />
          ) : (
            <>
              <h2 className="sec-h">
                <LockOutlined /> Chọn phương thức thanh toán
              </h2>
              {!methods && !error && <Skeleton active />}
              {methods && !opts.length && (
                <Alert type="warning" showIcon message="Hiện chưa bật cách thanh toán nào. Vui lòng liên hệ nhà xe hoặc thử lại sau." />
              )}
              <div className="pay-methods" role="radiogroup" aria-label="Phương thức thanh toán">
                {opts.map((m) => (
                  <button
                    type="button"
                    key={m.key}
                    className={`pay-method ${choice === m.key ? 'on' : ''}`}
                    role="radio"
                    aria-checked={choice === m.key}
                    disabled={!!mock || state === 'paying'}
                    onClick={() => setChoice(m.key)}
                  >
                    <span className="pm-radio" />
                    <span className="pm-icon">{m.icon}</span>
                    <span className="pm-text">
                      <b>{m.title}</b>
                      <small>{m.text}</small>
                    </span>
                  </button>
                ))}
              </div>
              {picked?.kind === 'vnpay' && <p className="info-note">Bạn sẽ được chuyển sang trang VNPay để thanh toán, xong sẽ tự quay lại đây.</p>}
              {picked?.kind === 'mock' && <p className="info-note">Cổng giả lập chỉ để kiểm thử trên máy, không thu tiền thật.</p>}
            </>
          )}
          {state === 'failed' && <Alert type="warning" showIcon message={error ?? 'Thanh toán không thành công. Bạn có thể thử lại trước khi đơn hết hạn.'} />}
          {error && state !== 'failed' && <Alert type="error" showIcon message={error} />}
        </section>

        <aside className="card summary">
          <h3>Đơn {code}</h3>
          {booking && (
            <>
              <p className="sum-route">
                {booking.trip.originCity} → {booking.trip.destinationCity}
              </p>
              <p>
                {fmtDate(booking.trip.departAt)} · <b>{fmtTime(booking.trip.departAt)}</b> · Ghế {booking.seats.map((s) => s.code).join(', ')}
              </p>
              {booking.discountAmount > 0 && (
                <div className="sum-line">
                  <span>Giảm giá{booking.couponCode ? ` (${booking.couponCode})` : ''}</span>
                  <span>−{money(booking.discountAmount)}</span>
                </div>
              )}
              {booking.status === 'PENDING_PAYMENT' && <p className="muted">Giữ chỗ đến {fmtDateTime(booking.expiresAt)}</p>}
            </>
          )}
          <div className="sum-total">
            <span>Tổng thanh toán</span>
            <b className="pay-amount">{money(amount)}</b>
          </div>
          <div className="pay-actions">
            {bank ? (
              <>
                <button className="btn-primary btn-block" onClick={() => nav('/ve-cua-toi')}>
                  Tôi đã chuyển khoản
                </button>
                <button className="btn-outline btn-block" onClick={() => setBank(null)}>
                  Chọn cách khác
                </button>
              </>
            ) : mock ? (
              <>
                <button className="btn-primary btn-block" disabled={state === 'paying'} onClick={() => mockPay('success')}>
                  <LockOutlined /> {state === 'paying' ? 'Đang xử lý…' : 'Giả lập thành công'}
                </button>
                <button className="btn-outline btn-block" disabled={state === 'paying'} onClick={() => mockPay('fail')}>
                  Giả lập thất bại
                </button>
              </>
            ) : (
              <button className="btn-primary btn-block" disabled={!picked || state === 'paying'} onClick={start}>
                <LockOutlined /> {state === 'paying' ? 'Đang xử lý…' : 'Thanh toán'}
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Mã VietQR + thông tin chuyển khoản để khách tự chuyển bằng app ngân hàng */
function BankPanel({ bank, copy }: { bank: BankPay; copy: (text: string, what: string) => void }) {
  const row = (label: string, value: string, what: string, strong = false) => (
    <div className="bank-row">
      <span>{label}</span>
      <b className={strong ? 'hl' : ''}>{value}</b>
      <button type="button" className="btn-ghost" onClick={() => copy(value, what)} aria-label={`Chép ${what}`}>
        <CopyOutlined />
      </button>
    </div>
  );
  return (
    <div className="bank-pay">
      <h2 className="sec-h">
        <BankOutlined /> Chuyển khoản QR ngân hàng
      </h2>
      <div className="bank-grid">
        <img src={bank.qr} width={220} height={220} alt="Mã VietQR chuyển khoản" />
        <div>
          <p className="muted">Mở app ngân hàng, chọn quét QR. Số tiền và nội dung đã được điền sẵn; nếu nhập tay, ghi đúng nội dung bên dưới.</p>
          {row('Ngân hàng', bank.bank.bankName, 'tên ngân hàng')}
          {row('Số tài khoản', bank.bank.accountNo, 'số tài khoản')}
          {row('Chủ tài khoản', bank.bank.accountName, 'tên chủ tài khoản')}
          {row('Số tiền', String(bank.amount), 'số tiền', true)}
          {row('Nội dung', bank.content, 'nội dung', true)}
        </div>
      </div>
      <Alert
        type="info"
        showIcon
        message={`Vui lòng chuyển trước ${fmtDateTime(bank.expiresAt)}.`}
        description="Nhân viên đối chiếu sao kê rồi xác nhận, vé điện tử sẽ gửi qua email và hiện ở mục Vé của tôi. Chuyển sau thời hạn giữ chỗ mà ghế đã có người mua thì khoản tiền được hoàn lại."
      />
    </div>
  );
}
