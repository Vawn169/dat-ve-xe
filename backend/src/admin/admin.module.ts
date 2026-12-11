import { Body, Controller, Delete, Get, HttpStatus, Injectable, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { IsOmittable, IsYmd, ParseIdPipe } from '../common/validation';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BookingStatus, PaymentStatus, Prisma, RefundStatus, Role, SupportStatus, TripSeatStatus, TripStatus } from '@prisma/client';
import { IsBoolean, IsEnum, IsString, Length } from 'class-validator';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Roles } from '../common/decorators/auth.decorators';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { HAS_MONEY, MONEY } from '../common/revenue';

export class UpdateUserDto {
  @IsOmittable() @IsEnum(Role) role?: Role;
  @IsOmittable() @IsBoolean() isLocked?: boolean;
}

export class KbDto {
  @IsString() @Length(2, 200) title: string;
  @IsString() @Length(2, 10000) content: string;
}

export class StatsQuery {
  /** YYYY-MM-DD theo giờ Việt Nam */
  @IsYmd() from: string;
  @IsYmd() to: string;
}

const DAY_MS = 86_400_000;
const vnStart = (ymd: string) => new Date(`${ymd}T00:00:00+07:00`);
/** Ngày theo giờ Việt Nam, dạng YYYY-MM-DD */
const vnYmd = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
/**
 * Ngày theo giờ Việt Nam của một cột thời gian. Cột lưu giờ UTC không kèm múi giờ nên phải khai báo UTC trước
 * rồi mới đổi sang giờ Việt Nam; bỏ bước đầu thì chuyến chạy trước 14:00 bị tính vào hôm trước.
 */
const vnDay = (col: string) => Prisma.raw(`to_char(${col} AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')`);
const pct = (part: number, total: number) => (total ? Math.round((part / total) * 1000) / 10 : 0);
/** Chuyến sắp hết chỗ: còn 1–3 ghế trống */
const isAlmostFull = (sold: number, total: number) => total - sold > 0 && total - sold <= 3;

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- F29 người dùng ----------
  users(q?: string) {
    const s = q?.trim();
    return this.prisma.user.findMany({
      where: s ? { OR: [{ email: { contains: s, mode: 'insensitive' } }, { fullName: { contains: s, mode: 'insensitive' } }, { phone: { contains: s } }] } : {},
      select: { id: true, fullName: true, email: true, phone: true, role: true, isLocked: true, deletedAt: true, createdAt: true, _count: { select: { bookings: true } } },
      orderBy: { id: 'asc' },
      take: 300,
    });
  }

  async updateUser(id: number, me: AuthUser, dto: UpdateUserDto) {
    if (id === me.id) throw new AppException(ErrorCode.FORBIDDEN, 'Không tự đổi quyền hoặc tự khóa chính mình', HttpStatus.FORBIDDEN);
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (!target) throw notFound('người dùng');
    if (target.deletedAt) throw new AppException(ErrorCode.CONFLICT, 'Tài khoản này đã bị chủ tài khoản xóa', HttpStatus.CONFLICT);
    // Khóa tài khoản: hủy luôn mọi token đã cấp, mở khóa lại cũng phải đăng nhập lại
    const data = dto.isLocked ? { ...dto, tokenVersion: { increment: 1 } } : dto;
    return this.prisma.user.update({ where: { id }, data, select: { id: true, role: true, isLocked: true } });
  }

  /** Chi tiết một tài khoản: chi tiêu, số đơn theo trạng thái, đơn gần đây. Không trả mật khẩu. */
  async userDetail(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, fullName: true, email: true, phone: true, role: true, isLocked: true, deletedAt: true, createdAt: true, emailVerifiedAt: true },
    });
    if (!user) throw notFound('người dùng');
    const [groups, recent, openSupport] = await Promise.all([
      this.prisma.booking.groupBy({ by: ['status'], where: { userId: id }, _count: true, _sum: { totalAmount: true } }),
      this.prisma.booking.findMany({
        where: { userId: id },
        select: { code: true, status: true, totalAmount: true, createdAt: true, trip: { select: { departAt: true, route: { select: { originCity: true, destinationCity: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.prisma.supportRequest.count({ where: { userId: id, status: SupportStatus.OPEN } }),
    ]);
    const of = (s: BookingStatus) => groups.find((g) => g.status === s);
    return {
      ...user,
      bookings: groups.reduce((n, g) => n + g._count, 0),
      paid: of(BookingStatus.PAID)?._count ?? 0,
      cancelled: of(BookingStatus.CANCELLED)?._count ?? 0,
      spent: of(BookingStatus.PAID)?._sum.totalAmount ?? 0,
      openSupport,
      recent: recent.map((b) => ({
        code: b.code,
        status: b.status,
        totalAmount: b.totalAmount,
        createdAt: b.createdAt,
        departAt: b.trip.departAt,
        route: `${b.trip.route.originCity} → ${b.trip.route.destinationCity}`,
      })),
    };
  }

  /** Lịch sử giao dịch của một đơn. Không trả rawData và link thanh toán. */
  async bookingPayments(code: string) {
    const b = await this.prisma.booking.findUnique({ where: { code: code.toUpperCase() }, select: { id: true } });
    if (!b) throw notFound('đơn đặt vé');
    return this.prisma.payment.findMany({
      where: { bookingId: b.id },
      select: { id: true, provider: true, txnRef: true, amount: true, status: true, paidAt: true, createdAt: true },
      orderBy: { id: 'asc' },
    });
  }

  // ---------- F32 tri thức chatbot, lịch sử chat ----------
  kbList() {
    return this.prisma.kbDocument.findMany({ orderBy: { id: 'asc' } });
  }
  kbCreate(dto: KbDto) {
    return this.prisma.kbDocument.create({ data: dto });
  }
  async kbUpdate(id: number, dto: KbDto) {
    if (!(await this.prisma.kbDocument.findUnique({ where: { id } }))) throw notFound('tài liệu');
    return this.prisma.kbDocument.update({ where: { id }, data: dto });
  }
  async kbDelete(id: number) {
    if (!(await this.prisma.kbDocument.findUnique({ where: { id } }))) throw notFound('tài liệu');
    await this.prisma.kbDocument.delete({ where: { id } });
    return { id };
  }
  async chats() {
    const sessions = await this.prisma.chatSession.findMany({
      include: { user: { select: { fullName: true } }, messages: { orderBy: { id: 'asc' } } },
      orderBy: { startedAt: 'desc' },
      take: 100,
    });
    return sessions.map((s) => ({ id: s.id, startedAt: s.startedAt, user: s.user?.fullName ?? 'Khách', count: s.messages.length, messages: s.messages }));
  }

  // ---------- F35 nhật ký, hộp thư ----------
  auditLogs() {
    return this.prisma.auditLog.findMany({ include: { user: { select: { fullName: true, role: true } } }, orderBy: { id: 'desc' }, take: 300 });
  }
  mails() {
    return this.prisma.mailLog.findMany({ orderBy: { id: 'desc' }, take: 200 });
  }

  // ---------- Tổng quan ----------

  /**
   * Doanh thu các chuyến chạy trong khoảng [from, to) (theo ngày xe chạy, công thức chung ở common/revenue.ts).
   * bookings/tickets: số đơn / vé đang hợp lệ (PAID).
   */
  private async sales(from: Date, to: Date) {
    const [r] = await this.prisma.$queryRaw<{ revenue: bigint | null; owed: bigint | null; bookings: bigint; tickets: bigint | null }[]>(Prisma.sql`
      SELECT SUM(m.received - m.refunded) AS revenue, SUM(m.owed) AS owed,
             COUNT(*) FILTER (WHERE b.status = 'PAID') AS bookings,
             SUM((SELECT COUNT(*) FROM booking_items bi WHERE bi.booking_id = b.id)) FILTER (WHERE b.status = 'PAID') AS tickets
      FROM bookings b JOIN trips t ON t.id = b.trip_id ${MONEY}
      WHERE t.depart_at >= ${from} AND t.depart_at < ${to} AND ${HAS_MONEY}`);
    return { revenue: Number(r.revenue ?? 0), owed: Number(r.owed ?? 0), bookings: Number(r.bookings), tickets: Number(r.tickets ?? 0) };
  }

  /** Đếm két: tiền thực nhận và tiền đã hoàn xong trong khoảng [from, to), theo lúc tiền vào / ra (không theo ngày xe chạy) */
  private async cashFlow(from: Date, to: Date) {
    const [r] = await this.prisma.$queryRaw<{ received: bigint | null; refunded: bigint | null }[]>(Prisma.sql`
      SELECT (SELECT SUM(amount) FROM payments WHERE status IN ('SUCCESS', 'REFUNDED', 'REFUND_DUE') AND paid_at >= ${from} AND paid_at < ${to}) AS received,
             (SELECT SUM(amount) FROM refunds WHERE status = 'SUCCESS' AND processed_at >= ${from} AND processed_at < ${to}) AS refunded`);
    return { received: Number(r.received ?? 0), refunded: Number(r.refunded ?? 0) };
  }

  private bankPendingCount() {
    return this.prisma.payment.count({ where: { provider: 'bank', status: PaymentStatus.PENDING } });
  }

  /**
   * Số việc cần xử lý, cho chuông thông báo và số đỏ ở menu trang quản trị (tự gọi lại mỗi phút).
   * Nhân viên chỉ thấy việc của quầy (chuyển khoản, hỗ trợ, chuyến sắp hết chỗ); việc hoàn tiền chỉ quản trị viên thấy.
   */
  async tasks(role: Role, now = new Date()) {
    const [bankPending, openSupport, trips] = await Promise.all([
      this.bankPendingCount(),
      this.prisma.supportRequest.count({ where: { status: SupportStatus.OPEN } }),
      this.prisma.trip.findMany({
        where: { status: TripStatus.SCHEDULED, departAt: { gt: now, lte: new Date(now.getTime() + DAY_MS) } },
        select: { _count: { select: { tripSeats: true } }, tripSeats: { where: { status: TripSeatStatus.SOLD }, select: { id: true } } },
      }),
    ]);
    const almostFull = trips.filter((t) => isAlmostFull(t.tripSeats.length, t._count.tripSeats)).length;
    if (role !== Role.ADMIN) return { bankPending, openSupport, almostFull };
    const [needsRefund, refundDue] = await Promise.all([
      this.prisma.booking.count({ where: { status: BookingStatus.NEEDS_REFUND } }),
      // Yêu cầu hoàn cần người xử lý: tiền mặt/chuyển khoản phải trả tay, hoặc cổng từ chối
      this.prisma.refund.count({ where: { status: { in: [RefundStatus.MANUAL, RefundStatus.FAILED] } } }),
    ]);
    return { bankPending, openSupport, almostFull, needsRefund, refundDue };
  }

  /** Ô tìm kiếm chung: đơn theo mã vé / SĐT / email; quản trị viên tìm thêm được tài khoản */
  async search(q: string, role: Role) {
    const t = q.trim();
    if (t.length < 2) return { bookings: [], users: [] };
    const has = { contains: t, mode: 'insensitive' as const };
    const bookings = await this.prisma.booking.findMany({
      where: { OR: [{ code: { contains: t.toUpperCase() } }, { contactPhone: { contains: t } }, { contactEmail: has }] },
      select: {
        code: true, status: true, contactName: true, contactPhone: true,
        trip: { select: { departAt: true, route: { select: { originCity: true, destinationCity: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 8,
    });
    const users =
      role === Role.ADMIN
        ? await this.prisma.user.findMany({
            where: { OR: [{ email: has }, { phone: { contains: t } }, { fullName: has }] },
            select: { id: true, fullName: true, email: true, phone: true, role: true },
            orderBy: { id: 'asc' },
            take: 5,
          })
        : [];
    return {
      bookings: bookings.map(({ trip, ...b }) => ({ ...b, departAt: trip.departAt, route: `${trip.route.originCity} → ${trip.route.destinationCity}` })),
      users,
    };
  }

  /** Số liệu hôm nay, việc cần xử lý, chuyến sắp chạy và đơn mới */
  async overview(now = new Date()) {
    const today = vnYmd(now);
    const t0 = vnStart(today);
    const t1 = new Date(t0.getTime() + DAY_MS);
    const week = new Date(t0.getTime() - 6 * DAY_MS);
    const month = vnStart(`${today.slice(0, 7)}-01`);
    const last30 = new Date(t0.getTime() - 29 * DAY_MS);

    const todayTrips = { departAt: { gte: t0, lt: t1 }, status: { not: TripStatus.CANCELLED } };
    const [sToday, sYesterday, sMonth, cashToday, byDay, topRoutes, refundDue, needsRefund, pending, support, tripsToday, trips, recent, bankPending, runningNow, seatsToday, soldToday] = await Promise.all([
      this.sales(t0, t1),
      this.sales(new Date(t0.getTime() - DAY_MS), t0),
      this.sales(month, t1),
      this.cashFlow(t0, t1),
      this.prisma.$queryRaw<{ day: string; revenue: bigint; bookings: bigint }[]>(Prisma.sql`
        SELECT ${vnDay('t.depart_at')} AS day, SUM(m.received - m.refunded) AS revenue, COUNT(*) FILTER (WHERE b.status = 'PAID') AS bookings
        FROM bookings b JOIN trips t ON t.id = b.trip_id ${MONEY}
        WHERE t.depart_at >= ${week} AND t.depart_at < ${t1} AND ${HAS_MONEY}
        GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<{ route: string; revenue: bigint; bookings: bigint }[]>(Prisma.sql`
        SELECT r.origin_city || ' → ' || r.destination_city AS route, SUM(m.received - m.refunded) AS revenue, COUNT(*) FILTER (WHERE b.status = 'PAID') AS bookings
        FROM bookings b JOIN trips t ON t.id = b.trip_id JOIN routes r ON r.id = t.route_id ${MONEY}
        WHERE t.depart_at >= ${last30} AND t.depart_at < ${t1} AND ${HAS_MONEY}
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5`),
      this.prisma.refund.aggregate({ where: { status: { in: [RefundStatus.MANUAL, RefundStatus.FAILED] } }, _count: true, _sum: { amount: true } }),
      this.prisma.booking.count({ where: { status: BookingStatus.NEEDS_REFUND } }),
      this.prisma.booking.count({ where: { status: BookingStatus.PENDING_PAYMENT, expiresAt: { gt: now } } }),
      this.prisma.supportRequest.count({ where: { status: SupportStatus.OPEN } }),
      this.prisma.trip.count({ where: todayTrips }),
      this.prisma.trip.findMany({
        where: { status: TripStatus.SCHEDULED, departAt: { gt: now, lte: new Date(now.getTime() + DAY_MS) } },
        include: { route: { include: { operator: { select: { name: true } } } }, bus: true, tripSeats: { select: { status: true } } },
        orderBy: { departAt: 'asc' },
      }),
      this.prisma.booking.findMany({
        select: { code: true, status: true, channel: true, source: true, totalAmount: true, contactName: true, createdAt: true, trip: { select: { route: { select: { originCity: true, destinationCity: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
      this.bankPendingCount(),
      this.prisma.trip.count({ where: { departAt: { lte: now }, arriveAt: { gt: now }, status: { not: TripStatus.CANCELLED } } }),
      this.prisma.tripSeat.count({ where: { trip: todayTrips } }),
      this.prisma.tripSeat.count({ where: { trip: todayTrips, status: TripSeatStatus.SOLD } }),
    ]);
    const upcoming = trips.map((t) => {
      const sold = t.tripSeats.filter((s) => s.status === TripSeatStatus.SOLD).length;
      return {
        id: t.id,
        departAt: t.departAt,
        route: `${t.route.originCity} → ${t.route.destinationCity}`,
        operatorName: t.route.operator.name,
        plateNumber: t.bus.plateNumber,
        sold,
        total: t.tripSeats.length,
        occupancy: pct(sold, t.tripSeats.length),
      };
    });
    return {
      today,
      /** Doanh thu theo ngày xe chạy: chuyến hôm nay, hôm qua, từ đầu tháng tới hết hôm nay */
      sales: { today: sToday, yesterday: sYesterday, month: sMonth },
      /** Tiền vào / ra trong ngày hôm nay (để đếm két, không theo ngày xe chạy) */
      cashToday,
      tripsToday,
      /** Chuyến đã xuất bến nhưng chưa tới nơi */
      runningNow,
      /** Tỉ lệ ghế đã bán trên các chuyến chạy hôm nay (%) */
      occupancyToday: pct(soldToday, seatsToday),
      todo: {
        bankPending,
        almostFull: upcoming.filter((t) => isAlmostFull(t.sold, t.total)).length,
        refundDue: refundDue._count,
        refundDueAmount: refundDue._sum.amount ?? 0,
        needsRefund,
        pendingPayment: pending,
        openSupport: support,
        emptyTrips: upcoming.filter((t) => t.sold === 0).length,
      },
      byDay: byDay.map((d) => ({ day: d.day, revenue: Number(d.revenue), bookings: Number(d.bookings) })),
      topRoutes: topRoutes.map((r) => ({ route: r.route, revenue: Number(r.revenue), bookings: Number(r.bookings) })),
      upcomingCount: upcoming.length,
      upcoming: upcoming.slice(0, 8),
      recent: recent.map(({ trip, ...b }) => ({ ...b, route: `${trip.route.originCity} → ${trip.route.destinationCity}` })),
    };
  }

  // ---------- F30 thống kê ----------

  /** Số liệu tổng của một kỳ, theo ngày khởi hành */
  private async periodTotals(from: Date, to: Date) {
    const trip = { departAt: { gte: from, lt: to } };
    const where = { status: BookingStatus.PAID, trip };
    const [money, agg, tickets, cancelled, seats, sold, trips] = await Promise.all([
      this.prisma.$queryRaw<{ revenue: bigint | null; refunded: bigint | null; owed: bigint | null }[]>(Prisma.sql`
        SELECT SUM(m.received - m.refunded) AS revenue, SUM(m.refunded) AS refunded, SUM(m.owed) AS owed
        FROM bookings b JOIN trips t ON t.id = b.trip_id ${MONEY}
        WHERE t.depart_at >= ${from} AND t.depart_at < ${to} AND ${HAS_MONEY}`),
      this.prisma.booking.aggregate({ where, _sum: { discountAmount: true }, _count: true }),
      this.prisma.bookingItem.count({ where: { booking: where } }),
      // Chỉ tính đơn hủy sau khi đã trả tiền (có ghi số tiền hoàn)
      this.prisma.booking.count({ where: { status: BookingStatus.CANCELLED, refundAmount: { not: null }, trip } }),
      this.prisma.tripSeat.count({ where: { trip } }),
      this.prisma.tripSeat.count({ where: { trip, status: TripSeatStatus.SOLD } }),
      this.prisma.trip.count({ where: trip }),
    ]);
    return {
      trips,
      /** Tiền thực nhận − tiền đã hoàn xong (gồm phí hủy nhà xe giữ lại) */
      revenue: Number(money[0].revenue ?? 0),
      /** Tiền đã hoàn xong cho khách */
      refunded: Number(money[0].refunded ?? 0),
      /** Còn nợ khách: phải hoàn nhưng chưa trả xong */
      owed: Number(money[0].owed ?? 0),
      discount: agg._sum.discountAmount ?? 0,
      bookings: agg._count,
      tickets,
      occupancy: pct(sold, seats),
      cancelled,
      cancelRate: pct(cancelled, cancelled + agg._count),
    };
  }

  async stats(q: StatsQuery) {
    const from = vnStart(q.from);
    const to = new Date(vnStart(q.to).getTime() + DAY_MS);
    if (to <= from) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Khoảng ngày không hợp lệ');
    // Kỳ trước dài bằng kỳ này. Kỳ chưa kết thúc (còn ngày ở tương lai) thì không so sánh.
    const prevFrom = new Date(from.getTime() * 2 - to.getTime());
    const comparable = q.to <= vnYmd(new Date());

    /** Gộp theo một cột, cùng công thức doanh thu nên tổng các dòng bằng doanh thu. Số đơn / vé: đơn đang hợp lệ. */
    const groupBy = (col: string) =>
      this.prisma.$queryRaw<{ name: string; revenue: bigint; owed: bigint; bookings: bigint; tickets: bigint | null }[]>(Prisma.sql`
        SELECT ${Prisma.raw(col)} AS name, SUM(m.received - m.refunded) AS revenue, SUM(m.owed) AS owed,
               COUNT(*) FILTER (WHERE b.status = 'PAID') AS bookings,
               SUM((SELECT COUNT(*) FROM booking_items bi WHERE bi.booking_id = b.id)) FILTER (WHERE b.status = 'PAID') AS tickets
        FROM bookings b JOIN trips t ON t.id = b.trip_id JOIN routes r ON r.id = t.route_id JOIN operators o ON o.id = r.operator_id ${MONEY}
        WHERE t.depart_at >= ${from} AND t.depart_at < ${to} AND ${HAS_MONEY}
        GROUP BY 1 ORDER BY 2 DESC, 1`);
    const num = (rows: { name: string; revenue: bigint; owed: bigint; bookings: bigint; tickets: bigint | null }[]) =>
      rows.map((x) => ({ name: x.name, revenue: Number(x.revenue), owed: Number(x.owed), bookings: Number(x.bookings), tickets: Number(x.tickets ?? 0) }));

    const [total, previous, byDay, byRoute, byOperator, byProvider, byChannel, byTrip, trips] = await Promise.all([
      this.periodTotals(from, to),
      comparable ? this.periodTotals(prevFrom, from) : null,
      groupBy(vnDay('t.depart_at').sql),
      groupBy("r.origin_city || ' → ' || r.destination_city"),
      groupBy('o.name'),
      groupBy("COALESCE(m.provider, 'khac')"),
      // Kênh bán: tại quầy, hoặc online chia theo nguồn website / ứng dụng
      groupBy("CASE WHEN b.channel = 'COUNTER' THEN 'COUNTER' ELSE COALESCE(b.source::text, 'WEB') END"),
      groupBy('t.id::text'),
      this.prisma.trip.findMany({
        where: { departAt: { gte: from, lt: to } },
        include: { route: true, bus: true, tripSeats: { select: { status: true } } },
        orderBy: { departAt: 'asc' },
      }),
    ]);
    const money = new Map(num(byTrip).map((x) => [Number(x.name), x]));
    const tripRows = trips.map((t) => {
      const seats = t.tripSeats.length;
      const sold = t.tripSeats.filter((s) => s.status === TripSeatStatus.SOLD).length;
      return {
        id: t.id,
        departAt: t.departAt,
        route: `${t.route.originCity} → ${t.route.destinationCity}`,
        busType: t.bus.busType,
        status: t.status,
        sold,
        total: seats,
        occupancy: pct(sold, seats),
        revenue: money.get(t.id)?.revenue ?? 0,
        owed: money.get(t.id)?.owed ?? 0,
      };
    });
    return {
      from: q.from,
      to: q.to,
      ...total,
      previous: previous && { ...previous, from: vnYmd(prevFrom), to: vnYmd(new Date(from.getTime() - 1)) },
      trips: tripRows.length,
      byDay: num(byDay).map(({ name, ...x }) => ({ day: name, ...x })),
      byRoute: num(byRoute).map(({ name, ...x }) => ({ route: name, ...x })),
      byOperator: num(byOperator),
      byProvider: num(byProvider),
      byChannel: num(byChannel),
      tripRows,
    };
  }

  async statsExcel(q: StatsQuery): Promise<Buffer> {
    const s = await this.stats(q);
    const wb = new ExcelJS.Workbook();
    const head = (ws: ExcelJS.Worksheet) => {
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B7A5E' } };
    };
    const sum = wb.addWorksheet('Tổng quan');
    sum.columns = [{ header: 'Chỉ số', key: 'k', width: 28 }, { header: 'Giá trị', key: 'v', width: 22 }];
    sum.addRows([
      { k: 'Từ ngày', v: s.from },
      { k: 'Đến ngày', v: s.to },
      { k: 'Doanh thu (VNĐ) = tiền nhận − đã hoàn', v: s.revenue },
      { k: 'Đã hoàn xong cho khách (VNĐ)', v: s.refunded },
      { k: 'Còn nợ khách (VNĐ)', v: s.owed },
      { k: 'Tổng giảm giá (VNĐ)', v: s.discount },
      { k: 'Số đơn đã thanh toán', v: s.bookings },
      { k: 'Số vé (ghế) đã bán', v: s.tickets },
      { k: 'Số chuyến', v: s.trips },
      { k: 'Tỉ lệ lấp đầy trung bình (%)', v: s.occupancy },
      { k: 'Đơn hủy sau khi thanh toán', v: s.cancelled },
      { k: 'Tỉ lệ hủy (%)', v: s.cancelRate },
    ]);
    head(sum);
    const d = wb.addWorksheet('Theo ngày');
    d.columns = [{ header: 'Ngày', key: 'day', width: 14 }, { header: 'Doanh thu (VNĐ)', key: 'revenue', width: 18 }, { header: 'Số đơn', key: 'bookings', width: 10 }];
    d.addRows(s.byDay);
    head(d);
    const r = wb.addWorksheet('Theo tuyến');
    r.columns = [{ header: 'Tuyến', key: 'route', width: 34 }, { header: 'Doanh thu (VNĐ)', key: 'revenue', width: 18 }, { header: 'Số vé', key: 'tickets', width: 10 }];
    r.addRows(s.byRoute);
    head(r);
    const extra = (
      [
        ['Theo nhà xe', 'Nhà xe', s.byOperator, {}],
        ['Theo phương thức', 'Phương thức thanh toán', s.byProvider, { mock: 'Cổng giả lập', vnpay: 'VNPay', cash: 'Tiền mặt', bank: 'Chuyển khoản', khac: 'Khác' }],
        ['Theo kênh bán', 'Kênh bán', s.byChannel, { WEB: 'Website', APP: 'Ứng dụng', COUNTER: 'Tại quầy' }],
      ] as [string, string, typeof s.byOperator, Record<string, string>][]
    ).map(([title, header, rows, label]) => {
      const ws = wb.addWorksheet(title);
      ws.columns = [
        { header, key: 'name', width: 30 },
        { header: 'Doanh thu (VNĐ)', key: 'revenue', width: 18 },
        { header: 'Số đơn', key: 'bookings', width: 10 },
        { header: 'Số vé', key: 'tickets', width: 10 },
      ];
      ws.addRows(rows.map((x) => ({ ...x, name: label[x.name] ?? x.name })));
      head(ws);
      return ws;
    });
    const t = wb.addWorksheet('Lấp đầy theo chuyến');
    t.columns = [
      { header: 'Mã chuyến', key: 'id', width: 10 },
      { header: 'Khởi hành', key: 'when', width: 18 },
      { header: 'Tuyến', key: 'route', width: 34 },
      { header: 'Loại xe', key: 'busType', width: 20 },
      { header: 'Đã bán', key: 'sold', width: 9 },
      { header: 'Tổng ghế', key: 'total', width: 9 },
      { header: 'Lấp đầy (%)', key: 'occupancy', width: 11 },
      { header: 'Doanh thu (VNĐ)', key: 'revenue', width: 16 },
      { header: 'Còn nợ khách (VNĐ)', key: 'owed', width: 16 },
    ];
    t.addRows(
      s.tripRows.map((x) => ({
        ...x,
        when: new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(x.departAt),
      })),
    );
    head(t);
    for (const ws of [sum, d, r, ...extra]) ws.getColumn(2).numFmt = '#,##0';
    for (const c of [8, 9]) t.getColumn(c).numFmt = '#,##0';
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

@ApiTags('Quản trị')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('users')
  users(@Query('q') q?: string) {
    return this.admin.users(q);
  }

  @Get('users/:id')
  userDetail(@Param('id', ParseIdPipe) id: number) {
    return this.admin.userDetail(id);
  }

  @Patch('users/:id')
  updateUser(@Param('id', ParseIdPipe) id: number, @CurrentUser() me: AuthUser, @Body() dto: UpdateUserDto) {
    return this.admin.updateUser(id, me, dto);
  }

  @Get('kb')
  kb() {
    return this.admin.kbList();
  }

  @Post('kb')
  kbCreate(@Body() dto: KbDto) {
    return this.admin.kbCreate(dto);
  }

  @Patch('kb/:id')
  kbUpdate(@Param('id', ParseIdPipe) id: number, @Body() dto: KbDto) {
    return this.admin.kbUpdate(id, dto);
  }

  @Delete('kb/:id')
  kbDelete(@Param('id', ParseIdPipe) id: number) {
    return this.admin.kbDelete(id);
  }

  @Get('chats')
  chats() {
    return this.admin.chats();
  }

  @Get('audit-logs')
  audit() {
    return this.admin.auditLogs();
  }

  /** Hộp thư thử nghiệm: email hệ thống đã gửi (bản xem trước chưa có máy chủ mail) */
  @Roles(Role.ADMIN, Role.STAFF)
  @Get('mails')
  mails() {
    return this.admin.mails();
  }

  /** Số việc cần xử lý (chuông thông báo, số đỏ ở menu) */
  @Roles(Role.ADMIN, Role.STAFF)
  @Get('tasks')
  tasks(@CurrentUser() user: AuthUser) {
    return this.admin.tasks(user.role);
  }

  /** Ô tìm kiếm chung ở thanh trên cùng trang quản trị */
  @Roles(Role.ADMIN, Role.STAFF)
  @Get('search')
  search(@CurrentUser() user: AuthUser, @Query('q') q = '') {
    return this.admin.search(String(q).slice(0, 100), user.role);
  }

  /** Tổng quan: số liệu hôm nay, việc cần xử lý, chuyến sắp chạy, đơn mới */
  @Get('overview')
  overview() {
    return this.admin.overview();
  }

  /** Lịch sử giao dịch thanh toán của một đơn */
  @Get('bookings/:code/payments')
  bookingPayments(@Param('code') code: string) {
    return this.admin.bookingPayments(code);
  }

  @Get('stats')
  stats(@Query() q: StatsQuery) {
    return this.admin.stats(q);
  }

  @Get('stats/export')
  async export(@Query() q: StatsQuery, @Res() res: Response) {
    const buf = await this.admin.statsExcel(q);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="thong-ke-${q.from}_${q.to}.xlsx"`);
    res.end(buf);
  }
}

@Module({ controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
