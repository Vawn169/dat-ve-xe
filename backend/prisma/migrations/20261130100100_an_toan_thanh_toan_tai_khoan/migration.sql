-- AlterTable
ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMP(3),
ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN "coupon_reserved" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN "payment_url" TEXT;

-- Trước đây lượt dùng mã chỉ được tính khi đơn đã thanh toán
UPDATE "bookings" SET "coupon_reserved" = true WHERE "coupon_id" IS NOT NULL AND "status" = 'PAID';

-- Đơn cũ bị trả tiền nhiều lần: giữ giao dịch thành công đầu tiên, các giao dịch còn lại phải hoàn riêng
UPDATE "payments" SET "status" = 'REFUND_DUE'
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "booking_id" ORDER BY "paid_at" NULLS LAST, "id") AS rn
    FROM "payments" WHERE "status" = 'SUCCESS'
  ) t WHERE t.rn > 1
);

-- Chốt chặn cuối cùng ở CSDL: mỗi đơn có tối đa 1 giao dịch SUCCESS (Prisma chưa khai báo được index có điều kiện)
CREATE UNIQUE INDEX "payments_one_success_per_booking" ON "payments"("booking_id") WHERE "status" = 'SUCCESS';
