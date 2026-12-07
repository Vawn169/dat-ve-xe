import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CostCategory, Prisma, Role } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/decorators/auth.decorators';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { IsYmd, ParseIdPipe } from '../common/validation';
import { PrismaService } from '../prisma/prisma.service';

export class ProfitQuery {
  /** YYYY-MM-DD theo giờ Việt Nam, tính theo ngày chuyến chạy */
  @IsYmd() from: string;
  @IsYmd() to: string;
}

export class TripCostDto {
  @IsEnum(CostCategory) category: CostCategory;
  /** Số tiền (đồng) */
  @IsInt() @Min(1) @Max(1_000_000_000) amount: number;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

/** Khoảng tối đa của một báo cáo, để một lần xem không quét cả năm dữ liệu */
const MAX_DAYS = 92;
const DAY_MS = 86_400_000;
const vnStart = (ymd: string) => new Date(`${ymd}T00:00:00+07:00`);

interface TripRow {
  id: number;
  departAt: Date;
  status: string;
  routeId: number;
  route: string;
  plate: string;
  received: bigint | null;
  refunded: bigint | null;
  tickets: bigint | null;
  cost: bigint | null;
  costItems: bigint | null;
}

/**
 * Lời / lỗ theo chuyến. Doanh thu của chuyến = tiền thực nhận của các đơn thuộc chuyến
 * (giao dịch thành công, kể cả đã hoàn hoặc trả thừa) trừ đi mọi khoản phải hoàn lại cho khách.
 * Như vậy phí hủy vé được tính là doanh thu, tiền trả thừa không được tính.
 */
@Injectable()
export class FinanceService {
  constructor(private readonly prisma: PrismaService) {}

  async profit(q: ProfitQuery) {
    const t0 = vnStart(q.from);
    const t1 = new Date(vnStart(q.to).getTime() + DAY_MS);
    if (t1 <= t0) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Ngày bắt đầu phải trước ngày kết thúc');
    if (t1.getTime() - t0.getTime() > MAX_DAYS * DAY_MS) throw new AppException(ErrorCode.VALIDATION_FAILED, `Mỗi lần xem tối đa ${MAX_DAYS} ngày`);

    const rows = await this.prisma.$queryRaw<TripRow[]>(Prisma.sql`
      WITH t AS (
        SELECT t.id, t.depart_at, t.status::text AS status, r.id AS route_id,
               r.origin_city || ' → ' || r.destination_city AS route, bu.plate_number AS plate
        FROM trips t JOIN routes r ON r.id = t.route_id JOIN buses bu ON bu.id = t.bus_id
        WHERE t.depart_at >= ${t0} AND t.depart_at < ${t1}
      ),
      received AS (
        SELECT b.trip_id, SUM(p.amount) AS v FROM payments p JOIN bookings b ON b.id = p.booking_id
        WHERE p.status IN ('SUCCESS', 'REFUNDED', 'REFUND_DUE') AND b.trip_id IN (SELECT id FROM t) GROUP BY 1
      ),
      refunded AS (
        SELECT trip_id, SUM(v) AS v FROM (
          SELECT b.trip_id, rf.amount AS v FROM refunds rf JOIN bookings b ON b.id = rf.booking_id WHERE b.trip_id IN (SELECT id FROM t)
          UNION ALL
          -- Đơn hủy từ trước khi có bảng refunds: chỉ có số tiền hoàn ghi trên đơn
          SELECT b.trip_id, b.refund_amount FROM bookings b
          WHERE b.trip_id IN (SELECT id FROM t) AND b.status = 'CANCELLED' AND b.refund_amount IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM refunds rf WHERE rf.booking_id = b.id)
        ) x GROUP BY 1
      ),
      tickets AS (
        SELECT b.trip_id, COUNT(*) AS v FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
        WHERE b.status = 'PAID' AND b.trip_id IN (SELECT id FROM t) GROUP BY 1
      ),
      costs AS (SELECT trip_id, SUM(amount) AS v, COUNT(*) AS n FROM trip_costs WHERE trip_id IN (SELECT id FROM t) GROUP BY 1)
      SELECT t.id, t.depart_at AS "departAt", t.status, t.route_id AS "routeId", t.route, t.plate,
             received.v AS received, refunded.v AS refunded, tickets.v AS tickets, costs.v AS cost, costs.n AS "costItems"
      FROM t
      LEFT JOIN received ON received.trip_id = t.id
      LEFT JOIN refunded ON refunded.trip_id = t.id
      LEFT JOIN tickets ON tickets.trip_id = t.id
      LEFT JOIN costs ON costs.trip_id = t.id
      ORDER BY t.depart_at, t.id`);

    const byCat = await this.prisma.tripCost.groupBy({
      by: ['category'],
      where: { trip: { departAt: { gte: t0, lt: t1 } } },
      _sum: { amount: true },
    });

    const trips = rows.map((r) => {
      const revenue = Number(r.received ?? 0) - Number(r.refunded ?? 0);
      const cost = Number(r.cost ?? 0);
      return {
        tripId: r.id,
        departAt: r.departAt,
        status: r.status,
        routeId: r.routeId,
        route: r.route,
        plate: r.plate,
        tickets: Number(r.tickets ?? 0),
        revenue,
        cost,
        profit: revenue - cost,
        /** Chưa nhập khoản chi nào: lời của chuyến này chưa đáng tin */
        hasCost: Number(r.costItems ?? 0) > 0,
      };
    });

    const routes = new Map<number, { routeId: number; route: string; trips: number; revenue: number; cost: number; profit: number; missingCost: number }>();
    for (const t of trips) {
      const x = routes.get(t.routeId) ?? { routeId: t.routeId, route: t.route, trips: 0, revenue: 0, cost: 0, profit: 0, missingCost: 0 };
      x.trips++;
      x.revenue += t.revenue;
      x.cost += t.cost;
      x.profit += t.profit;
      if (!t.hasCost && t.status !== 'CANCELLED') x.missingCost++;
      routes.set(t.routeId, x);
    }
    const sum = (k: 'revenue' | 'cost' | 'profit') => trips.reduce((a, t) => a + t[k], 0);
    return {
      from: q.from,
      to: q.to,
      totals: {
        trips: trips.length,
        revenue: sum('revenue'),
        cost: sum('cost'),
        profit: sum('profit'),
        missingCost: trips.filter((t) => !t.hasCost && t.status !== 'CANCELLED').length,
      },
      costByCategory: Object.fromEntries(byCat.map((c) => [c.category, c._sum.amount ?? 0])),
      routes: [...routes.values()].sort((a, b) => b.profit - a.profit),
      trips,
    };
  }

  private async trip(id: number) {
    const t = await this.prisma.trip.findUnique({ where: { id }, include: { route: true, bus: true } });
    if (!t) throw notFound('chuyến');
    return t;
  }

  async costs(tripId: number) {
    const t = await this.trip(tripId);
    const costs = await this.prisma.tripCost.findMany({
      where: { tripId },
      include: { createdBy: { select: { fullName: true } } },
      orderBy: { id: 'asc' },
    });
    return {
      trip: { id: t.id, departAt: t.departAt, route: `${t.route.originCity} → ${t.route.destinationCity}`, plate: t.bus.plateNumber, status: t.status },
      costs: costs.map((c) => ({ id: c.id, category: c.category, amount: c.amount, note: c.note, createdAt: c.createdAt, createdBy: c.createdBy?.fullName ?? null })),
    };
  }

  async addCost(tripId: number, dto: TripCostDto, user: AuthUser) {
    await this.trip(tripId);
    return this.prisma.tripCost.create({ data: { tripId, category: dto.category, amount: dto.amount, note: dto.note?.trim() || null, createdById: user.id } });
  }

  /** Chép các khoản chi của chuyến gần nhất trước đó cùng tuyến có nhập chi phí (chuyến chạy đều thì chi phí gần như giống nhau) */
  async copyLast(tripId: number, user: AuthUser) {
    const t = await this.trip(tripId);
    if (await this.prisma.tripCost.count({ where: { tripId } })) {
      throw new AppException(ErrorCode.CONFLICT, 'Chuyến này đã có chi phí, xóa bớt trước khi chép', HttpStatus.CONFLICT);
    }
    const src = await this.prisma.trip.findFirst({
      where: { routeId: t.routeId, id: { not: tripId }, departAt: { lt: t.departAt }, costs: { some: {} } },
      orderBy: { departAt: 'desc' },
      include: { costs: { orderBy: { id: 'asc' } } },
    });
    if (!src) throw new AppException(ErrorCode.NOT_FOUND, 'Chưa có chuyến nào trước đó cùng tuyến có chi phí để chép', HttpStatus.NOT_FOUND);
    await this.prisma.tripCost.createMany({
      data: src.costs.map((c) => ({ tripId, category: c.category, amount: c.amount, note: c.note, createdById: user.id })),
    });
    return { copiedFromTripId: src.id, count: src.costs.length };
  }

  async removeCost(id: number) {
    const r = await this.prisma.tripCost.deleteMany({ where: { id } });
    if (!r.count) throw notFound('khoản chi');
    return { id };
  }
}

@ApiTags('Quản trị – lời/lỗ')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  /** Lời / lỗ theo chuyến và theo tuyến trong khoảng ngày chạy */
  @Get('profit')
  profit(@Query() q: ProfitQuery) {
    return this.finance.profit(q);
  }

  @Get('trips/:id/costs')
  costs(@Param('id', ParseIdPipe) id: number) {
    return this.finance.costs(id);
  }

  @Post('trips/:id/costs')
  addCost(@Param('id', ParseIdPipe) id: number, @Body() dto: TripCostDto, @CurrentUser() user: AuthUser) {
    return this.finance.addCost(id, dto, user);
  }

  @HttpCode(200)
  @Post('trips/:id/costs/copy-last')
  copyLast(@Param('id', ParseIdPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.finance.copyLast(id, user);
  }

  @Delete('costs/:id')
  removeCost(@Param('id', ParseIdPipe) id: number) {
    return this.finance.removeCost(id);
  }
}

@Module({ controllers: [FinanceController], providers: [FinanceService] })
export class FinanceModule {}
