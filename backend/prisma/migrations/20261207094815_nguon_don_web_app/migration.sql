-- CreateEnum
CREATE TYPE "BookingSource" AS ENUM ('WEB', 'APP');

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "source" "BookingSource";

-- Đơn online có từ trước không biết đặt từ đâu (trước đây không ghi nguồn): coi là đặt từ website
UPDATE "bookings" SET "source" = 'WEB' WHERE "channel" = 'ONLINE';
