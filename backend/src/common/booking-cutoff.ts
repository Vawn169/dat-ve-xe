/**
 * Hạn chót đặt vé online: ngừng bán trước giờ xe tới điểm đón một khoảng thời gian.
 * Tính theo từng điểm đón (khách đón ở điểm sau được đặt muộn hơn), không theo giờ xuất bến đầu tiên.
 * Đổi bằng biến môi trường BOOKING_CUTOFF_MINUTES (mặc định 15 phút).
 */
export const BOOKING_CUTOFF_MINUTES = Number(process.env.BOOKING_CUTOFF_MINUTES ?? 15);

type StopLike = { type: string; offsetMinutes: number };

/** Giờ chót đặt vé nếu đón ở điểm có offset này */
export const pickupDeadline = (departAt: Date, offsetMinutes: number) =>
  new Date(departAt.getTime() + (offsetMinutes - BOOKING_CUTOFF_MINUTES) * 60_000);

/** Giờ chót đặt vé của cả chuyến = hạn của điểm đón cuối cùng */
export function tripDeadline(departAt: Date, stops: StopLike[]) {
  const offsets = stops.filter((s) => s.type !== 'DROPOFF').map((s) => s.offsetMinutes);
  return pickupDeadline(departAt, offsets.length ? Math.max(...offsets) : 0);
}
