import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CostCategory, Prisma, Role } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/decorators/auth.decorators';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { IsYmd, ParseIdPipe } from '../common/validation';
import { PrismaService } from '../prisma/prisma.service';
import { MONEY } from '../common/revenue';

export class ReconcileQuery {
  /** Ngày đối soát YYYY-MM-DD theo giờ Việt Nam */
  @IsYmd() date: string;
}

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
  revenue: bigint | null;
  owed: bigint | null;
  tickets: bigint | null;
  cost: bigint | null;
  costItems: bigint | null;
}

/**
 * Lời / lỗ theo chuyến. Doanh thu của chuyến = tiền thực nhận − tiền đã hoàn xong (cách tính chung, common/revenue.ts),
 * khoản hoàn chưa trả hiện riêng là "còn nợ khách". Phí hủy vé nhà xe giữ lại được tính là doanh thu.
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
      money AS (
        SELECT b.trip_id, SUM(m.received - m.refunded) AS revenue, SUM(m.owed) AS owed
        FROM bookings b ${MONEY} WHERE b.trip_id IN (SELECT id FROM t) GROUP BY 1
      ),
      tickets AS (
        SELECT b.trip_id, COUNT(*) AS v FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
        WHERE b.status = 'PAID' AND b.trip_id IN (SELECT id FROM t) GROUP BY 1
      ),
      costs AS (SELECT trip_id, SUM(amount) AS v, COUNT(*) AS n FROM trip_costs WHERE trip_id IN (SELECT id FROM t) GROUP BY 1)
      SELECT t.id, t.depart_at AS "departAt", t.status, t.route_id AS "routeId", t.route, t.plate,
             money.revenue AS revenue, money.owed AS owed, tickets.v AS tickets, costs.v AS cost, costs.n AS "costItems"
      FROM t
      LEFT JOIN money ON money.trip_id = t.id
      LEFT JOIN tickets ON tickets.trip_id = t.id
      LEFT JOIN costs ON costs.trip_id = t.id
      ORDER BY t.depart_at, t.id`);

    const byCat = await this.prisma.tripCost.groupBy({
      by: ['category'],
      where: { trip: { departAt: { gte: t0, lt: t1 } } },
      _sum: { amount: true },
    });

    const trips = rows.map((r) => {
      const revenue = Number(r.revenue ?? 0);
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
        /** Còn nợ khách: phải hoàn nhưng chưa trả xong */
        owed: Number(r.owed ?? 0),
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
        owed: trips.reduce((a, t) => a + t.owed, 0),
        cost: sum('cost'),
        profit: sum('profit'),
        missingCost: trips.filter((t) => !t.hasCost && t.status !== 'CANCELLED').length,
      },
      costByCategory: Object.fromEntries(byCat.map((c) => [c.category, c._sum.amount ?? 0])),
      routes: [...routes.values()].sort((a, b) => b.profit - a.profit),
      trips,
    };
  }

  /**
   * Đối soát cuối ngày (đếm két): tiền vào / ra TRONG NGÀY theo lúc nhận tiền / lúc hoàn xong, không theo ngày xe chạy.
   * - Mỗi nhân viên: tiền mặt bán tại quầy, tiền mặt đã trả lại khách, số phải nộp; chuyển khoản đã xác nhận.
   * - Cổng online, tổng hoàn đã trả, và mọi khoản còn nợ khách (không giới hạn ngày).
   */
  async reconcile(q: ReconcileQuery) {
    const t0 = vnStart(q.date);
    const t1 = new Date(t0.getTime() + DAY_MS);
    const RECEIVED = Prisma.sql`p.status IN ('SUCCESS', 'REFUNDED', 'REFUND_DUE') AND p.paid_at >= ${t0} AND p.paid_at < ${t1}`;
    const [cash, bank, cashRefunds, byProvider, refunded, owed, bankPending] = await Promise.all([
      this.prisma.$queryRaw<{ staff_id: number | null; n: bigint; v: bigint }[]>(Prisma.sql`
        SELECT b.sold_by_id AS staff_id, COUNT(*) AS n, SUM(p.amount) AS v
        FROM payments p JOIN bookings b ON b.id = p.booking_id
        WHERE p.provider = 'cash' AND ${RECEIVED} GROUP BY 1`),
      this.prisma.$queryRaw<{ staff_id: number | null; n: bigint; v: bigint }[]>(Prisma.sql`
        SELECT (p.raw_data->>'confirmedBy')::int AS staff_id, COUNT(*) AS n, SUM(p.amount) AS v
        FROM payments p WHERE p.provider = 'bank' AND ${RECEIVED} GROUP BY 1`),
      this.prisma.$queryRaw<{ staff_id: number | null; v: bigint }[]>(Prisma.sql`
        SELECT rf.processed_by_id AS staff_id, SUM(rf.amount) AS v
        FROM refunds rf JOIN payments p ON p.id = rf.payment_id
        WHERE p.provider = 'cash' AND rf.status = 'SUCCESS' AND rf.processed_at >= ${t0} AND rf.processed_at < ${t1} GROUP BY 1`),
      this.prisma.$queryRaw<{ provider: string; n: bigint; v: bigint }[]>(Prisma.sql`
        SELECT p.provider, COUNT(*) AS n, SUM(p.amount) AS v FROM payments p WHERE ${RECEIVED} GROUP BY 1 ORDER BY 3 DESC`),
      this.prisma.$queryRaw<{ v: bigint | null }[]>(Prisma.sql`
        SELECT SUM(amount) AS v FROM refunds WHERE status = 'SUCCESS' AND processed_at >= ${t0} AND processed_at < ${t1}`),
      this.prisma.refund.findMany({
        where: { status: { not: 'SUCCESS' } },
        include: { payment: { select: { provider: true } }, booking: { select: { code: true, contactName: true, contactPhone: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.payment.count({ where: { provider: 'bank', status: 'PENDING' } }),
    ]);

    const ids = [...new Set([...cash, ...bank, ...cashRefunds].map((r) => r.staff_id).filter((x): x is number => x != null))];
    const users = new Map((await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    const pick = <T extends { staff_id: number | null }>(rows: T[], id: number | null) => rows.find((r) => r.staff_id === id);
    const staffIds = [...new Set([...cash, ...bank, ...cashRefunds].map((r) => r.staff_id))];
    const staffs = staffIds
      .map((id) => {
        const c = pick(cash, id);
        const cashIn = Number(c?.v ?? 0);
        const out = Number(pick(cashRefunds, id)?.v ?? 0);
        return {
          staffId: id,
          name: id == null ? 'Không rõ người làm' : (users.get(id) ?? `Tài khoản #${id}`),
          cashTickets: Number(c?.n ?? 0),
          cash: cashIn,
          /** Tiền mặt đã trả lại khách trong ngày */
          cashRefunded: out,
          /** Tiền mặt người này phải nộp lại */
          cashToHandIn: cashIn - out,
          bankConfirmed: Number(pick(bank, id)?.v ?? 0),
          bankCount: Number(pick(bank, id)?.n ?? 0),
        };
      })
      .sort((a, b) => b.cash + b.bankConfirmed - (a.cash + a.bankConfirmed));

    const sumP = (f: (p: string) => boolean) => byProvider.filter((r) => f(r.provider)).reduce((a, r) => a + Number(r.v), 0);
    const received = sumP(() => true);
    const refundedV = Number(refunded[0]?.v ?? 0);
    const owedRows = owed.map((r) => ({
      refundId: r.id,
      code: r.booking.code,
      contactName: r.booking.contactName,
      contactPhone: r.booking.contactPhone,
      amount: r.amount,
      reason: r.reason,
      status: r.status,
      provider: r.payment.provider,
      createdAt: r.createdAt,
    }));
    return {
      date: q.date,
      totals: {
        cash: sumP((p) => p === 'cash'),
        bank: sumP((p) => p === 'bank'),
        online: sumP((p) => p !== 'cash' && p !== 'bank'),
        received,
        /** Tiền đã hoàn xong trong ngày (mọi cách) */
        refunded: refundedV,
        net: received - refundedV,
        /** Tổng còn nợ khách (mọi ngày) */
        owed: owedRows.reduce((a, r) => a + r.amount, 0),
        bankPending,
      },
      byProvider: byProvider.map((r) => ({ provider: r.provider, count: Number(r.n), amount: Number(r.v) })),
      staffs,
      owed: owedRows,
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

  /** Đối soát cuối ngày: tiền mặt theo nhân viên, chuyển khoản, cổng online, tiền hoàn, còn nợ khách */
  @Get('reconcile')
  reconcile(@Query() q: ReconcileQuery) {
    return this.finance.reconcile(q);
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
