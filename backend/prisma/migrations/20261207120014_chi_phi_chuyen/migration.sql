-- CreateEnum
CREATE TYPE "CostCategory" AS ENUM ('FUEL', 'DRIVER', 'TOLL', 'STATION', 'OTHER');

-- CreateTable
CREATE TABLE "trip_costs" (
    "id" SERIAL NOT NULL,
    "trip_id" INTEGER NOT NULL,
    "category" "CostCategory" NOT NULL,
    "amount" INTEGER NOT NULL,
    "note" TEXT,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_costs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trip_costs_trip_id_idx" ON "trip_costs"("trip_id");

-- AddForeignKey
ALTER TABLE "trip_costs" ADD CONSTRAINT "trip_costs_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_costs" ADD CONSTRAINT "trip_costs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
