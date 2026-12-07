import type { BookingStatus } from './types';

// Mọi giờ hiển thị theo giờ Việt Nam, bất kể máy người xem đặt múi giờ nào.
const TZ = 'Asia/Ho_Chi_Minh';

export const money = (n: number) => `${n.toLocaleString('vi-VN')}đ`;

export const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).format(new Date(iso));

export const fmtDate = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TZ }).format(new Date(iso));

/** Ngày hôm nay theo giờ Việt Nam, dạng YYYY-MM-DD */
export const vnToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

export const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** "Thứ Sáu, 21/11/2026" từ YYYY-MM-DD */
export const fmtYmd = (ymd: string) =>
  new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${ymd}T00:00:00Z`),
  );

export const duration = (from: string, to: string) => {
  const m = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60000);
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} giờ ${m % 60} phút` : `${h} giờ`;
};

/** Giờ khởi hành (0–23) theo giờ Việt Nam */
export const hourVN = (iso: string) => (new Date(iso).getUTCHours() + 7) % 24;

export const addMinutes = (iso: string, minutes: number) => new Date(new Date(iso).getTime() + minutes * 60000).toISOString();

export const STATUS: Record<BookingStatus, { label: string; color: string }> = {
  PENDING_PAYMENT: { label: 'Chờ thanh toán', color: 'gold' },
  PAID: { label: 'Đã thanh toán', color: 'green' },
  CANCELLED: { label: 'Đã hủy', color: 'default' },
  EXPIRED: { label: 'Hết hạn thanh toán', color: 'default' },
  PAYMENT_FAILED: { label: 'Thanh toán lỗi', color: 'red' },
  NEEDS_REFUND: { label: 'Chờ hoàn tiền', color: 'volcano' },
};

/** Phương thức thanh toán */
export const PROVIDER: Record<string, string> = { mock: 'Cổng giả lập', vnpay: 'VNPay', cash: 'Tiền mặt', bank: 'Chuyển khoản', khac: 'Khác' };

export const REFUND_REASON: Record<string, string> = { CANCEL: 'Hủy vé', TRIP_CANCELLED: 'Nhà xe hủy chuyến', CHANGE_TRIP: 'Đổi vé rẻ hơn', OVERPAID: 'Trả thừa' };

/** Trạng thái yêu cầu hoàn tiền, cách gọi cho quản trị */
export const REFUND_STATUS: Record<string, { label: string; color: string }> = {
  PENDING: { label: 'Đang gửi cổng', color: 'gold' },
  SUCCESS: { label: 'Đã hoàn', color: 'green' },
  FAILED: { label: 'Cổng từ chối', color: 'red' },
  MANUAL: { label: 'Chờ trả tay', color: 'orange' },
};

/** Cùng trạng thái, cách nói cho khách */
export const REFUND_STATUS_CUSTOMER: Record<string, string> = {
  PENDING: 'đang xử lý',
  SUCCESS: 'đã hoàn',
  FAILED: 'đang xử lý',
  MANUAL: 'nhà xe sẽ liên hệ trả lại',
};

export const PAYMENT_STATUS: Record<string, { label: string; color: string }> = {
  PENDING: { label: 'Đang chờ', color: 'gold' },
  SUCCESS: { label: 'Thành công', color: 'green' },
  FAILED: { label: 'Thất bại', color: 'red' },
  REFUNDED: { label: 'Đã hoàn', color: 'default' },
  REFUND_DUE: { label: 'Cần hoàn riêng', color: 'volcano' },
};

export const GENDER: Record<string, string> = { MALE: 'Nam', FEMALE: 'Nữ', OTHER: 'Khác' };

/** Link mở vị trí điểm đón/trả trên Google Maps (F11) */
export const mapsLink = (s: { lat: number | null; lng: number | null; name: string; address: string }) =>
  s.lat != null && s.lng != null
    ? `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name} ${s.address}`)}`;

export const fmtDateTime = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ }).format(new Date(iso));

/** "21/11/2026" theo giờ Việt Nam */
export const fmtDay = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TZ }).format(new Date(iso));

/** Ngày (theo giờ Việt Nam) của một thời điểm, dạng YYYY-MM-DD */
export const vnYmd = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
/** Số ngày chênh giữa 2 thời điểm theo lịch Việt Nam (chuyến qua đêm đến ngày hôm sau = 1) */
export const dayShift = (fromIso: string, toIso: string) =>
  Math.round((Date.parse(`${vnYmd(toIso)}T00:00:00Z`) - Date.parse(`${vnYmd(fromIso)}T00:00:00Z`)) / 86_400_000);

/** Kênh bán của đơn: tại quầy, hoặc online đặt từ website / ứng dụng (đơn online cũ chưa ghi nguồn coi là website) */
export const channelLabel = (b: { channel: string; source?: string | null }) =>
  b.channel === 'COUNTER' ? 'Tại quầy' : b.source === 'APP' ? 'Ứng dụng' : 'Website';
