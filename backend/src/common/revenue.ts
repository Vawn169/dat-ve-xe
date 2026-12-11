import { Prisma } from '@prisma/client';

/**
 * CÁCH TÍNH DOANH THU CHUNG cho Tổng quan, Thống kê, Lời/lỗ và Đối soát (đã chốt 11/12/2026):
 *   doanh thu = tiền thực nhận − tiền đã hoàn xong cho khách
 *   còn nợ khách = các khoản phải hoàn nhưng chưa trả xong (chờ cổng, chờ trả tay, cổng từ chối)
 * Phí hủy nhà xe giữ lại vì thế được tính vào doanh thu. Các trang đều gộp theo NGÀY XE CHẠY của đơn.
 *
 * Dùng sau mệnh đề FROM có bảng bookings với bí danh `b`:  FROM bookings b ... ${MONEY}
 * Cho ra cột m.received, m.refunded, m.owed, m.provider (cách trả tiền đầu tiên của đơn).
 */
export const MONEY = Prisma.sql`
  CROSS JOIN LATERAL (
    SELECT
      COALESCE((SELECT SUM(p.amount) FROM payments p
                WHERE p.booking_id = b.id AND p.status IN ('SUCCESS', 'REFUNDED', 'REFUND_DUE')), 0) AS received,
      COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.booking_id = b.id AND rf.status = 'SUCCESS'), 0)
        -- Đơn hủy từ trước khi có bảng refunds: chỉ có số tiền hoàn ghi trên đơn, coi như đã hoàn
        + CASE WHEN b.status = 'CANCELLED' AND b.refund_amount IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM refunds rf WHERE rf.booking_id = b.id)
               THEN b.refund_amount ELSE 0 END AS refunded,
      COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.booking_id = b.id AND rf.status <> 'SUCCESS'), 0) AS owed,
      (SELECT p.provider FROM payments p
        WHERE p.booking_id = b.id AND p.status IN ('SUCCESS', 'REFUNDED', 'REFUND_DUE') ORDER BY p.id LIMIT 1) AS provider
  ) m`;

/** Đơn có liên quan tới tiền hoặc đang là vé hợp lệ (bỏ đơn hết hạn / hủy khi chưa trả) */
export const HAS_MONEY = Prisma.sql`(b.status = 'PAID' OR m.received > 0)`;
