import { Prisma, StopType } from '@prisma/client';

/**
 * Bán vé theo chặng. Một vé chiếm ghế trên khoảng [from, to) tính theo số thứ tự điểm dừng (orderNo)
 * từ điểm đón tới điểm trả. Hai vé cùng ghế được bán nếu khoảng của chúng không chồng nhau,
 * ví dụ ghế A1 bán chặng Sài Gòn → Bảo Lộc rồi bán tiếp Bảo Lộc → Đà Lạt.
 *
 * Tuyến chỉ có điểm đón (PICKUP) ở đầu và điểm trả (DROPOFF) ở cuối thì mọi vé đều chồng nhau,
 * nên chạy y như trước khi có bán theo chặng.
 */
export interface Span {
  from: number;
  to: number;
}

/** Cả tuyến: chồng lên mọi vé */
export const FULL_SPAN: Span = { from: -1, to: 1_000_000 };

type StopLite = { id: number; type: StopType; orderNo: number; offsetMinutes: number };

/** Tuyến có điểm dừng giữa đường (vừa đón vừa trả) mới bán theo chặng */
export const isSegmented = (stops: { type: StopType }[]) => stops.some((s) => s.type === StopType.BOTH);

/** Khoảng chặng của cặp điểm đón/trả; thiếu một trong hai thì coi như cả tuyến */
export function spanOf(stops: StopLite[], pickupId?: number, dropoffId?: number): Span {
  const p = stops.find((s) => s.id === pickupId);
  const d = stops.find((s) => s.id === dropoffId);
  return p && d ? { from: p.orderNo, to: d.orderNo } : FULL_SPAN;
}

/**
 * Giá chặng: đi trọn tuyến (lên ở điểm đón đầu tuyến, xuống ở điểm trả cuối tuyến) giữ nguyên giá chuyến.
 * Lên hoặc xuống ở điểm giữa đường thì tính theo tỉ lệ thời gian đi trên tổng thời gian tuyến,
 * làm tròn lên 1.000đ, không thấp hơn 1.000đ và không cao hơn giá cả tuyến.
 */
export function segmentFare(basePrice: number, stops: StopLite[], pickupId?: number, dropoffId?: number): number {
  const p = stops.find((s) => s.id === pickupId);
  const d = stops.find((s) => s.id === dropoffId);
  if (!p || !d || (p.type !== StopType.BOTH && d.type !== StopType.BOTH)) return basePrice;
  const offsets = stops.map((s) => s.offsetMinutes);
  const total = Math.max(...offsets) - Math.min(...offsets);
  if (total <= 0) return basePrice;
  const ratio = (d.offsetMinutes - p.offsetMinutes) / total;
  return Math.min(basePrice, Math.max(1000, Math.ceil((basePrice * ratio) / 1000) * 1000));
}

type Db = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/** Các ghế (tripSeatId) đã có vé còn hiệu lực chồng lên khoảng chặng (bỏ qua một đơn, dùng khi đổi vé) */
export async function soldOverlap(db: Db, tripSeatIds: number[], span: Span, excludeBookingId = 0): Promise<Set<number>> {
  if (!tripSeatIds.length) return new Set();
  const rows = await db.$queryRaw<{ id: number }[]>(Prisma.sql`
    SELECT DISTINCT bi.trip_seat_id AS id
    FROM booking_items bi
    JOIN bookings b ON b.id = bi.booking_id
    JOIN stops ps ON ps.id = b.pickup_stop_id
    JOIN stops ds ON ds.id = b.dropoff_stop_id
    WHERE bi.trip_seat_id IN (${Prisma.join(tripSeatIds)})
      AND b.status = 'PAID' AND b.id <> ${excludeBookingId}
      AND ps.order_no < ${span.to} AND ds.order_no > ${span.from}`);
  return new Set(rows.map((r) => r.id));
}

/**
 * Tính lại trạng thái ghế sau khi hủy / đổi vé: còn vé chặng nào thì vẫn SOLD (gắn đơn mới nhất), hết thì AVAILABLE.
 * Ghế đang khóa (BLOCKED) giữ nguyên.
 */
export async function refreshSeats(db: Db, tripSeatIds: number[]) {
  if (!tripSeatIds.length) return;
  await db.$executeRaw(Prisma.sql`
    UPDATE trip_seats ts SET
      booking_id = x.booking_id,
      status = (CASE WHEN x.booking_id IS NULL THEN 'AVAILABLE' ELSE 'SOLD' END)::"TripSeatStatus"
    FROM (
      SELECT t.id, (
        SELECT b.id FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
        WHERE bi.trip_seat_id = t.id AND b.status = 'PAID' ORDER BY b.id DESC LIMIT 1
      ) AS booking_id
      FROM trip_seats t WHERE t.id IN (${Prisma.join(tripSeatIds)})
    ) x
    WHERE ts.id = x.id AND ts.status <> 'BLOCKED'`);
}
