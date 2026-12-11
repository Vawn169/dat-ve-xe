import { BOOKING_CUTOFF_MINUTES, pickupDeadline, tripDeadline } from '../common/booking-cutoff';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BookingChannel, BookingSource, BookingStatus, Gender, PaymentStatus, Prisma, RefundReason, RefundStatus, Role, StopType, TripSeatStatus, TripStatus } from '@prisma/client';
import { AuthUser } from '../common/decorators/auth.decorators';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { escapeHtml } from '../common/html';
import { generateTicketCode, maskPhone } from '../common/ticket-code';
import { CouponsService } from '../coupons/coupons.module';
import { MailService, mailLayout } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { SeatsGateway } from '../realtime/seats.gateway';
import { canChange, CHANGE_MIN_HOURS, quoteCancel } from './cancel-policy';
import { ChangeTripDto, CounterBookingDto, CreateBookingDto, ListBookingsQuery, PassengerDto, ReviewDto } from './dto/booking.dto';
import { HoldService } from './hold.service';
import { isSegmented, refreshSeats, segmentFare, soldOverlap, spanOf, type Span } from './segment';
import { parseTicketCode, qrDataUrl, renderTicketPdf, ticketEmailHtml, vnDate, vnTime, vnd } from './ticket.util';

export const MAX_SEATS_PER_BOOKING = 5;

const BOOKING_INCLUDE = {
  trip: { include: { route: { include: { operator: { select: { name: true } } } }, bus: true } },
  pickupStop: true,
  dropoffStop: true,
  items: { include: { tripSeat: { include: { seat: true } } }, orderBy: { id: 'asc' } },
  review: true,
  refunds: { orderBy: { id: 'asc' } },
  coupon: { select: { code: true } },
} satisfies Prisma.BookingInclude;
type BookingFull = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

class SeatConflictError extends Error {}

interface CreateOpts {
  /** Người giữ ghế (khách online hoặc nhân viên quầy) */
  actorId: number;
  /** Chủ đơn (null khi bán tại quầy) */
  ownerId: number | null;
  channel: BookingChannel;
  /** Đơn online: đặt từ website hay ứng dụng */
  source?: BookingSource;
  soldById?: number;
}

@Injectable()
export class BookingService {
  private readonly logger = new Logger(BookingService.name);
  private readonly holdTtl: number;
  private readonly paymentTtl: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly holds: HoldService,
    private readonly gateway: SeatsGateway,
    private readonly coupons: CouponsService,
    private readonly mail: MailService,
    config: ConfigService,
  ) {
    this.holdTtl = Number(config.get('HOLD_TTL_SECONDS') ?? 600);
    this.paymentTtl = Number(config.get('PAYMENT_TTL_SECONDS') ?? 480);
  }

  /** RefundService (module thanh toán) gắn hàm này để gửi lệnh hoàn ngay sau khi hủy/đổi vé xong, không đợi lượt chạy định kỳ */
  refundQueued?: () => void;

  /** Cổng trả tiền lại tự động được; tiền mặt và chuyển khoản thì nhân viên trả tay */
  static readonly AUTO_REFUND_PROVIDERS = ['mock', 'vnpay'];

  /**
   * Ghi yêu cầu hoàn tiền trong cùng transaction với việc hủy/đổi vé (server dừng giữa chừng thì không mất yêu cầu).
   * Không hoàn quá số tiền còn lại của giao dịch gốc. Trả về số tiền thực sự được ghi hoàn (0 nếu không có giao dịch).
   */
  private async queueRefund(tx: Prisma.TransactionClient, bookingId: number, amount: number, reason: RefundReason): Promise<number> {
    if (amount <= 0) return 0;
    const payment = await tx.payment.findFirst({ where: { bookingId, status: PaymentStatus.SUCCESS }, orderBy: { id: 'desc' } });
    if (!payment) return 0;
    const done = await tx.refund.aggregate({ where: { paymentId: payment.id }, _sum: { amount: true } });
    const value = Math.min(amount, payment.amount - (done._sum.amount ?? 0));
    if (value <= 0) return 0;
    await tx.refund.create({
      data: {
        paymentId: payment.id,
        bookingId,
        amount: value,
        reason,
        status: BookingService.AUTO_REFUND_PROVIDERS.includes(payment.provider) ? RefundStatus.PENDING : RefundStatus.MANUAL,
      },
    });
    return value;
  }

  /** Ghế đã bán cho chặng chồng lên span. Tuyến không bán theo chặng: ghế SOLD là đã bán (không cần truy vấn thêm). */
  private async takenSeats<T extends { id: number; status: TripSeatStatus }>(stops: { type: StopType }[], seats: T[], span: Span, excludeBookingId?: number) {
    const sold = seats.filter((ts) => ts.status === TripSeatStatus.SOLD);
    if (!sold.length || !isSegmented(stops)) return sold;
    const overlap = await soldOverlap(this.prisma, sold.map((ts) => ts.id), span, excludeBookingId);
    return sold.filter((ts) => overlap.has(ts.id));
  }

  private kickRefunds() {
    try {
      this.refundQueued?.();
    } catch (e) {
      this.logger.error(`Không gửi được lệnh hoàn ngay: ${(e as Error).message}`);
    }
  }

  // ---------------- Sơ đồ ghế & giữ ghế ----------------

  /** Sơ đồ ghế. Truyền điểm đón/trả thì trạng thái và giá tính cho đúng chặng đó (tuyến có điểm giữa đường). */
  async seatMap(tripId: number, userId?: number, pickupStopId?: number, dropoffStopId?: number) {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      include: {
        route: { include: { stops: { orderBy: { orderNo: 'asc' } } } },
        bus: { include: { layout: true } },
        tripSeats: { include: { seat: true }, orderBy: { seatId: 'asc' } },
      },
    });
    if (!trip) throw notFound('chuyến');
    const holders = await this.holds.holders(tripId, trip.tripSeats.map((ts) => ts.seatId));
    const stops = trip.route.stops;
    const segmented = isSegmented(stops);
    // Tuyến không có điểm giữa đường: ghế đã bán là bán cả tuyến, giữ cách đọc trạng thái cũ (không thêm truy vấn)
    const sold = segmented
      ? await soldOverlap(this.prisma, trip.tripSeats.filter((ts) => ts.status === TripSeatStatus.SOLD).map((ts) => ts.id), spanOf(stops, pickupStopId, dropoffStopId))
      : null;
    const fare = segmentFare(trip.basePrice, stops, pickupStopId, dropoffStopId);

    return {
      trip: {
        id: trip.id,
        departAt: trip.departAt,
        arriveAt: trip.arriveAt,
        basePrice: trip.basePrice,
        status: trip.status,
        originCity: trip.route.originCity,
        destinationCity: trip.route.destinationCity,
        busType: trip.bus.busType,
        /** Có điểm lên/xuống giữa đường: chọn điểm đón/trả trước rồi mới chọn ghế */
        segmented,
        /** Giá vé (chưa cộng phụ thu ghế) cho chặng đang xem */
        fare,
      },
      layout: { floors: trip.bus.layout.floors, rows: trip.bus.layout.rows, cols: trip.bus.layout.cols },
      holdTtlSeconds: this.holdTtl,
      seats: trip.tripSeats.map((ts, i) => {
        let status: string = sold && ts.status === TripSeatStatus.SOLD ? (sold.has(ts.id) ? TripSeatStatus.SOLD : TripSeatStatus.AVAILABLE) : ts.status;
        if (status === TripSeatStatus.AVAILABLE && holders[i] !== null) {
          status = holders[i] === userId ? 'HELD_BY_ME' : 'HELD';
        }
        return {
          seatId: ts.seatId,
          code: ts.seat.code,
          floor: ts.seat.floor,
          rowNo: ts.seat.rowNo,
          colNo: ts.seat.colNo,
          price: fare + ts.seat.priceExtra,
          femaleOnly: ts.seat.femaleOnly,
          status,
        };
      }),
    };
  }

  /** Giữ ghế. Tuyến bán theo chặng: ghế đã bán chặng khác (không chồng lên chặng khách chọn) vẫn giữ được. */
  async holdSeats(tripId: number, seatIds: number[], userId: number, pickupStopId?: number, dropoffStopId?: number) {
    const trip = await this.assertBookableTrip(tripId);
    const tripSeats = await this.prisma.tripSeat.findMany({ where: { tripId } });
    const byId = new Map(tripSeats.map((ts) => [ts.seatId, ts]));
    const span = spanOf(trip.route.stops, pickupStopId, dropoffStopId);
    for (const seatId of seatIds) {
      const ts = byId.get(seatId);
      if (!ts) throw new AppException(ErrorCode.SEAT_NOT_FOUND, 'Ghế không thuộc chuyến này', HttpStatus.NOT_FOUND, { seatId });
      if (ts.status === TripSeatStatus.BLOCKED) throw new AppException(ErrorCode.SEAT_TAKEN, 'Ghế này không mở bán', HttpStatus.CONFLICT, { seatId });
    }
    const sold = await this.takenSeats(trip.route.stops, seatIds.map((id) => byId.get(id)!), span);
    if (sold.length) {
      throw new AppException(ErrorCode.SEAT_TAKEN, 'Ghế đã được bán', HttpStatus.CONFLICT, { seatId: sold[0].seatId });
    }

    // Giới hạn tổng số ghế một người giữ trên một chuyến (chống giữ ghế ảo).
    const allIds = tripSeats.map((ts) => ts.seatId);
    const holders = await this.holds.holders(tripId, allIds);
    const alreadyMine = allIds.filter((id, i) => holders[i] === userId && !seatIds.includes(id)).length;
    if (alreadyMine + seatIds.length > MAX_SEATS_PER_BOOKING) {
      throw new AppException(ErrorCode.TOO_MANY_SEATS, `Mỗi lần chỉ được giữ tối đa ${MAX_SEATS_PER_BOOKING} ghế`);
    }

    await this.holds.holdAll(tripId, seatIds, userId, this.holdTtl);
    this.gateway.emitSeats(tripId, seatIds, 'HELD');
    return { tripId, seatIds, expiresInSeconds: this.holdTtl };
  }

  async releaseSeats(tripId: number, seatIds: number[], userId: number) {
    const released = await this.holds.release(tripId, seatIds, userId);
    this.gateway.emitSeats(tripId, released, 'AVAILABLE');
    return { tripId, releasedSeatIds: released };
  }

  // ---------------- Đặt vé ----------------

  /** Khách đặt online (F07 + F10 + F12) */
  async createBooking(userId: number, dto: CreateBookingDto, source: BookingSource = BookingSource.WEB) {
    const passengers: PassengerDto[] = dto.passengers ?? (dto.passengerNames ?? []).map((name) => ({ name }));
    return this.createInternal({ ...dto, passengers }, { actorId: userId, ownerId: userId, channel: BookingChannel.ONLINE, source });
  }

  /** Nhân viên bán tại quầy, thu tiền mặt (F23): tạo đơn rồi xác nhận đã thanh toán ngay */
  async counterSale(staffId: number, dto: CounterBookingDto) {
    const view = await this.createInternal(
      { ...dto, contactEmail: dto.contactEmail ?? '' },
      { actorId: staffId, ownerId: null, channel: BookingChannel.COUNTER, soldById: staffId },
    );
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { code: view.code } });
    const payment = await this.prisma.payment.create({
      data: { bookingId: booking.id, provider: 'cash', txnRef: `${booking.code}-CASH`, amount: booking.totalAmount },
    });
    return (await this.settlePayment(payment.id)).booking;
  }

  private async createInternal(
    dto: Omit<CreateBookingDto, 'passengerNames'> & { contactEmail: string; passengers?: PassengerDto[]; couponCode?: string },
    opts: CreateOpts,
  ) {
    if (dto.seatIds.length > MAX_SEATS_PER_BOOKING) {
      throw new AppException(ErrorCode.TOO_MANY_SEATS, `Mỗi đơn tối đa ${MAX_SEATS_PER_BOOKING} ghế`);
    }
    const trip = await this.assertBookableTrip(dto.tripId, dto.pickupStopId);
    await this.assertStops(trip.routeId, dto.pickupStopId, dto.dropoffStopId);

    const holders = await this.holds.holders(dto.tripId, dto.seatIds);
    const notMine = dto.seatIds.filter((_, i) => holders[i] !== opts.actorId);
    if (notMine.length) {
      throw new AppException(ErrorCode.SEAT_NOT_HELD, 'Hết thời gian giữ ghế hoặc ghế không do bạn giữ, vui lòng chọn lại', HttpStatus.CONFLICT, {
        seatIds: notMine,
      });
    }

    const tripSeats = await this.prisma.tripSeat.findMany({ where: { tripId: dto.tripId, seatId: { in: dto.seatIds } }, include: { seat: true } });
    const stops = trip.route.stops;
    if (
      tripSeats.length !== dto.seatIds.length ||
      tripSeats.some((ts) => ts.status === TripSeatStatus.BLOCKED) ||
      (await this.takenSeats(stops, tripSeats, spanOf(stops, dto.pickupStopId, dto.dropoffStopId))).length
    ) {
      throw new AppException(ErrorCode.SEAT_TAKEN, 'Có ghế đã được bán, vui lòng chọn lại', HttpStatus.CONFLICT);
    }

    // Ghế dành cho nữ (F10): hành khách ngồi ghế đó phải khai giới tính Nữ
    const order = new Map(dto.seatIds.map((id, i) => [id, i]));
    const passengerOf = (seatId: number) => dto.passengers?.[order.get(seatId) ?? -1];
    const wrong = tripSeats.filter((ts) => ts.seat.femaleOnly && passengerOf(ts.seatId)?.gender !== Gender.FEMALE);
    if (wrong.length) {
      throw new AppException(
        ErrorCode.FEMALE_ONLY_SEAT,
        `Ghế ${wrong.map((w) => w.seat.code).join(', ')} dành cho nữ. Vui lòng chọn giới tính Nữ cho hành khách ngồi ghế này hoặc chọn ghế khác.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Không cho tạo 2 đơn chờ thanh toán cho cùng một ghế (tránh trả tiền 2 lần).
    const pending = await this.prisma.bookingItem.findFirst({
      where: {
        tripSeatId: { in: tripSeats.map((ts) => ts.id) },
        booking: { status: BookingStatus.PENDING_PAYMENT, expiresAt: { gt: new Date() } },
      },
      include: { booking: { select: { code: true } } },
    });
    if (pending) {
      throw new AppException(ErrorCode.CONFLICT, 'Ghế đang nằm trong một đơn chờ thanh toán', HttpStatus.CONFLICT, { bookingCode: pending.booking.code });
    }

    const fare = segmentFare(trip.basePrice, stops, dto.pickupStopId, dto.dropoffStopId);
    const subtotal = tripSeats.reduce((sum, ts) => sum + fare + ts.seat.priceExtra, 0);
    const quote = dto.couponCode ? await this.coupons.quote(dto.couponCode, subtotal) : null;

    // Giữ ghế lâu hơn thời hạn thanh toán để tiền về rồi ghế vẫn còn (khó khăn #13).
    await this.holds.extend(dto.tripId, dto.seatIds, opts.actorId, this.paymentTtl + 120);

    const expiresAt = new Date(Date.now() + this.paymentTtl * 1000);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const booking = await this.prisma.$transaction(async (tx) => {
          // Giữ lượt mã ngay khi tạo đơn: khách không bị báo "hết lượt" sau khi đã trả tiền
          if (quote && !(await this.coupons.reserve(tx, quote.coupon.id))) {
            throw new AppException(ErrorCode.COUPON_INVALID, 'Mã giảm giá đã hết lượt sử dụng', HttpStatus.BAD_REQUEST);
          }
          return tx.booking.create({
            data: {
              code: generateTicketCode(),
              userId: opts.ownerId,
              soldById: opts.soldById,
              channel: opts.channel,
              source: opts.source ?? null,
              tripId: dto.tripId,
              pickupStopId: dto.pickupStopId,
              dropoffStopId: dto.dropoffStopId,
              contactName: dto.contactName,
              contactPhone: dto.contactPhone,
              contactEmail: dto.contactEmail.toLowerCase(),
              couponId: quote?.coupon.id,
              couponReserved: !!quote,
              discountAmount: quote?.discount ?? 0,
              totalAmount: subtotal - (quote?.discount ?? 0),
              expiresAt,
              items: {
                create: tripSeats.map((ts) => {
                  const p = passengerOf(ts.seatId);
                  return {
                    tripSeatId: ts.id,
                    price: fare + ts.seat.priceExtra,
                    passengerName: p?.name || dto.contactName,
                    gender: p?.gender,
                    age: p?.age,
                  };
                }),
              },
            },
            include: BOOKING_INCLUDE,
          });
        });
        return this.view(booking);
      } catch (e) {
        const isCodeClash = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
        if (!isCodeClash || attempt === 2) throw e;
      }
    }
    throw new Error('unreachable');
  }

  /**
   * Xử lý MỘT khoản tiền đã về (cổng thanh toán báo thành công, hoặc thu tiền mặt).
   * Trạng thái giao dịch, đơn, ghế và lượt mã giảm giá cùng nằm trong một transaction có khóa dòng đơn:
   *  - hai thông báo đến cùng lúc phải xếp hàng, không ghi đè kết quả của nhau;
   *  - server dừng giữa chừng thì không có gì được ghi, cổng báo lại lần sau vẫn xử lý được.
   * Đơn đã thanh toán hoặc đã hủy: giao dịch chuyển REFUND_DUE (hoàn riêng), đơn giữ nguyên.
   * Đơn hợp lệ nhưng ghế, chuyến hoặc lượt mã không còn: đơn chuyển NEEDS_REFUND.
   */
  async settlePayment(paymentId: number, rawData?: Prisma.InputJsonValue) {
    const { bookingId } = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { bookingId: true } });

    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.lockBooking(tx, bookingId);
        const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
        // FAILED rồi mới SUCCESS: khách thử lại trên cùng link, tiền đã về nên vẫn phải ghi nhận
        if (payment.status !== PaymentStatus.PENDING && payment.status !== PaymentStatus.FAILED) {
          return { duplicate: true, paymentStatus: payment.status };
        }
        const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: BOOKING_INCLUDE });
        const finishPayment = (status: PaymentStatus) => tx.payment.update({ where: { id: paymentId }, data: { status, paidAt: new Date(), rawData } });

        // Đơn vừa quá hạn mà tiền mới về: vẫn giao vé nếu ghế còn
        const waiting = booking.status === BookingStatus.PENDING_PAYMENT || booking.status === BookingStatus.EXPIRED;
        if (!waiting) {
          await finishPayment(PaymentStatus.REFUND_DUE);
          await tx.refund.create({
            data: {
              paymentId,
              bookingId,
              amount: payment.amount,
              reason: RefundReason.OVERPAID,
              status: BookingService.AUTO_REFUND_PROVIDERS.includes(payment.provider) ? RefundStatus.PENDING : RefundStatus.MANUAL,
            },
          });
          return { duplicate: false, paymentStatus: PaymentStatus.REFUND_DUE };
        }

        const ids = booking.items.map((i) => i.tripSeatId);
        const seats = await tx.$queryRaw<{ status: string }[]>(
          Prisma.sql`SELECT status::text AS status FROM trip_seats WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`,
        );
        // Đã khóa dòng ghế nên vé khác của cùng ghế phải đợi: kiểm tra chồng chặng ở đây là chắc chắn
        const span = { from: booking.pickupStop.orderNo, to: booking.dropoffStop.orderNo };
        const seatsOk =
          seats.length === ids.length &&
          seats.every((x) => x.status !== TripSeatStatus.BLOCKED) &&
          (await soldOverlap(tx, ids, span, bookingId)).size === 0;
        const tripOk = booking.trip.status === TripStatus.SCHEDULED;
        const couponOk = !booking.couponId || booking.couponReserved || (seatsOk && tripOk && (await this.coupons.reserve(tx, booking.couponId)));

        await finishPayment(PaymentStatus.SUCCESS);
        if (seatsOk && tripOk && couponOk) {
          await tx.tripSeat.updateMany({ where: { id: { in: ids } }, data: { status: TripSeatStatus.SOLD, bookingId } });
          await tx.booking.update({ where: { id: bookingId }, data: { status: BookingStatus.PAID, couponReserved: !!booking.couponId } });
        } else {
          await tx.booking.update({ where: { id: bookingId }, data: { status: BookingStatus.NEEDS_REFUND } });
          await this.coupons.release(tx, booking);
        }
        return { duplicate: false, paymentStatus: PaymentStatus.SUCCESS };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );

    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: BOOKING_INCLUDE });
    if (!result.duplicate) await this.afterSettle(booking, result.paymentStatus);
    return { ...result, booking: this.view(booking) };
  }

  /** Việc phụ sau khi đã ghi nhận tiền. Lỗi ở đây không được làm hỏng kết quả trả về cho cổng thanh toán. */
  private async afterSettle(booking: BookingFull, paymentStatus: PaymentStatus) {
    const seatIds = booking.items.map((i) => i.tripSeat.seatId);
    try {
      if (paymentStatus === PaymentStatus.REFUND_DUE) {
        this.logger.warn(`Đơn ${booking.code} (${booking.status}) nhận thêm tiền → đã ghi yêu cầu hoàn`);
        this.kickRefunds();
      } else if (booking.status === BookingStatus.PAID) {
        await this.holds.forceRelease(booking.tripId, seatIds);
        this.gateway.emitSeats(booking.tripId, seatIds, 'SOLD');
        await this.sendTicketEmail(booking);
      } else if (booking.status === BookingStatus.NEEDS_REFUND) {
        this.logger.warn(`Đơn ${booking.code} đã thanh toán nhưng không giao được vé → cần hoàn tiền`);
        if (booking.userId) {
          const released = await this.holds.release(booking.tripId, seatIds, booking.userId);
          this.gateway.emitSeats(booking.tripId, released, 'AVAILABLE');
        }
      }
    } catch (e) {
      this.logger.error(`Việc phụ sau thanh toán của đơn ${booking.code} lỗi: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Khóa dòng đơn tới hết transaction: mọi thao tác đổi trạng thái đơn phải gọi trước khi đọc lại đơn */
  private async lockBooking(tx: Prisma.TransactionClient, bookingId: number) {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId} FOR UPDATE`;
  }

  private async sendTicketEmail(b: BookingFull, title = 'Vé điện tử', note = '') {
    if (!b.contactEmail) return;
    await this.mail.send({
      to: b.contactEmail,
      subject: `${title} ${b.code} – ${b.trip.route.originCity} → ${b.trip.route.destinationCity}`,
      html: mailLayout(title, note + ticketEmailHtml(this.ticketData(b))),
      images: [{ cid: 'qr', dataUrl: await qrDataUrl(b.code) }],
    });
  }

  // ---------------- Xem, tra cứu, hủy ----------------

  async listMine(userId: number) {
    const rows = await this.prisma.booking.findMany({ where: { userId }, include: BOOKING_INCLUDE, orderBy: { createdAt: 'desc' } });
    return rows.map((b) => this.view(b));
  }

  async getForUser(code: string, user: AuthUser) {
    return this.view(await this.findManaged(code, user));
  }

  /** Tra cứu không cần đăng nhập: phải đúng cả mã vé và số điện thoại. */
  async lookup(code: string, phone: string) {
    const booking = await this.prisma.booking.findUnique({ where: { code: code.trim().toUpperCase() }, include: BOOKING_INCLUDE });
    if (!booking || booking.contactPhone !== phone) throw notFound('vé với mã và số điện thoại này');
    return this.view(booking, true);
  }

  /** Vé PDF (F15): chủ vé, nhân viên/quản trị, hoặc người biết mã + SĐT */
  async ticketPdf(code: string, user?: AuthUser, phone?: string) {
    const b = await this.prisma.booking.findUnique({ where: { code: parseTicketCode(code) }, include: BOOKING_INCLUDE });
    const allowed = b && ((user && this.canManage(b, user)) || (phone && b.contactPhone === phone));
    if (!b || !allowed) throw notFound('vé');
    if (b.status !== BookingStatus.PAID) throw new AppException(ErrorCode.CONFLICT, 'Chỉ tải được vé đã thanh toán', HttpStatus.CONFLICT);
    return renderTicketPdf(this.ticketData(b));
  }

  async cancel(code: string, user: AuthUser, fullRefund = false) {
    const { id } = await this.findManaged(code, user);
    const isAdmin = user.role === Role.ADMIN || user.role === Role.STAFF;

    // Khóa đơn rồi mới đọc trạng thái: không hủy dựa trên dữ liệu cũ khi tiền vừa về
    const { booking, updated, quote } = await this.prisma.$transaction(
      async (tx) => {
        await this.lockBooking(tx, id);
        const booking = await tx.booking.findUniqueOrThrow({ where: { id }, include: BOOKING_INCLUDE });

        if (booking.status === BookingStatus.PENDING_PAYMENT) {
          await this.coupons.release(tx, booking);
          const updated = await tx.booking.update({
            where: { id },
            data: { status: BookingStatus.CANCELLED, cancelledAt: new Date() },
            include: BOOKING_INCLUDE,
          });
          return { booking, updated, quote: null };
        }

        if (booking.status !== BookingStatus.PAID && booking.status !== BookingStatus.NEEDS_REFUND) {
          throw new AppException(ErrorCode.BOOKING_NOT_CANCELLABLE, 'Vé ở trạng thái này không hủy được', HttpStatus.CONFLICT);
        }
        // Khách đã lên xe: chỉ nhân viên/quản trị hủy hoàn 100% (lỗi từ nhà xe) mới được
        if (booking.items.some((i) => i.checkedInAt) && !(isAdmin && fullRefund)) {
          throw new AppException(ErrorCode.BOOKING_NOT_CANCELLABLE, 'Khách đã lên xe, vé không hủy được theo chính sách', HttpStatus.CONFLICT);
        }
        const quote =
          (isAdmin && fullRefund) || booking.status === BookingStatus.NEEDS_REFUND
            ? { allowed: true, feePercent: 0, fee: 0, refund: booking.totalAmount }
            : quoteCancel(booking.totalAmount, booking.trip.departAt);
        if (!quote.allowed) {
          throw new AppException(ErrorCode.BOOKING_NOT_CANCELLABLE, 'Đã quá thời hạn hủy vé theo chính sách', HttpStatus.CONFLICT, quote);
        }
        // Chỉ giao dịch dùng cho đơn này (tối đa 1). Khoản trả thừa REFUND_DUE có yêu cầu hoàn riêng, không gộp vào đây.
        const queued = await this.queueRefund(tx, id, quote.refund, RefundReason.CANCEL);
        await tx.payment.updateMany({ where: { bookingId: id, status: PaymentStatus.SUCCESS }, data: { status: PaymentStatus.REFUNDED } });
        await this.coupons.release(tx, booking);
        const updated = await tx.booking.update({
          where: { id },
          data: { status: BookingStatus.CANCELLED, cancelledAt: new Date(), refundAmount: (booking.refundAmount ?? 0) + queued || quote.refund },
          include: BOOKING_INCLUDE,
        });
        // Trả ghế: còn vé chặng khác trên ghế thì ghế vẫn là đã bán
        await refreshSeats(tx, booking.items.map((i) => i.tripSeatId));
        return { booking, updated, quote };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    const seatIds = booking.items.map((i) => i.tripSeat.seatId);

    if (!quote) {
      if (booking.userId) {
        const released = await this.holds.release(booking.tripId, seatIds, booking.userId);
        this.gateway.emitSeats(booking.tripId, released, 'AVAILABLE');
      }
      return this.view(updated);
    }

    this.gateway.emitSeats(booking.tripId, seatIds, 'AVAILABLE');
    this.kickRefunds();
    if (booking.contactEmail) {
      await this.mail.send({
        to: booking.contactEmail,
        subject: `Đã hủy vé ${booking.code}`,
        html: mailLayout(
          'Xác nhận hủy vé',
          `<p>Vé <b>${booking.code}</b> (${escapeHtml(booking.trip.route.originCity)} → ${escapeHtml(booking.trip.route.destinationCity)}, ${vnTime(booking.trip.departAt)} ${vnDate(booking.trip.departAt)}) đã được hủy.</p>
<p>Phí hủy: ${vnd(quote.fee)} (${quote.feePercent}%). Số tiền hoàn: <b>${vnd(quote.refund)}</b>, hoàn về phương thức đã thanh toán.</p>`,
        ),
      });
    }
    return { ...this.view(updated), cancelFee: quote.fee, feePercent: quote.feePercent };
  }

  /**
   * Đổi chuyến / đổi ngày (F19). Quy tắc mẫu: đổi trước giờ chạy ít nhất CHANGE_MIN_HOURS giờ, chỉ sang chuyến
   * cùng tuyến, cùng số ghế, ghế mới phải do khách đang giữ. Ghế mới đắt hơn thì chưa hỗ trợ (cần thanh toán thêm);
   * rẻ hơn thì ghi số tiền chênh lệch được hoàn.
   */
  async changeTrip(code: string, user: AuthUser, dto: ChangeTripDto) {
    const booking = await this.findManaged(code, user);
    if (booking.status !== BookingStatus.PAID) throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Chỉ đổi được vé đã thanh toán', HttpStatus.CONFLICT);
    if (booking.items.some((i) => i.checkedInAt)) throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Khách đã lên xe, vé không đổi được', HttpStatus.CONFLICT);
    if (!canChange(booking.trip.departAt)) {
      throw new AppException(ErrorCode.NOT_CHANGEABLE, `Chỉ đổi được vé trước giờ khởi hành ít nhất ${CHANGE_MIN_HOURS} giờ`, HttpStatus.CONFLICT);
    }
    if (dto.tripId === booking.tripId) throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Hãy chọn một chuyến khác');
    const newTrip = await this.assertBookableTrip(dto.tripId);
    if (newTrip.routeId !== booking.trip.routeId) throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Chỉ đổi sang chuyến cùng tuyến');
    if (dto.seatIds.length !== booking.items.length) {
      throw new AppException(ErrorCode.NOT_CHANGEABLE, `Vui lòng chọn đúng ${booking.items.length} ghế ở chuyến mới`);
    }
    const holders = await this.holds.holders(dto.tripId, dto.seatIds);
    if (holders.some((h) => h !== user.id)) {
      throw new AppException(ErrorCode.SEAT_NOT_HELD, 'Hết thời gian giữ ghế ở chuyến mới, vui lòng chọn lại', HttpStatus.CONFLICT);
    }
    const newSeats = await this.prisma.tripSeat.findMany({ where: { tripId: dto.tripId, seatId: { in: dto.seatIds } }, include: { seat: true } });
    const order = new Map(dto.seatIds.map((id, i) => [id, i]));
    newSeats.sort((a, b) => (order.get(a.seatId) ?? 0) - (order.get(b.seatId) ?? 0));
    const oldSubtotal = booking.items.reduce((s, i) => s + i.price, 0);
    const oldTotal = booking.totalAmount;
    const fare = segmentFare(newTrip.basePrice, newTrip.route.stops, booking.pickupStopId, booking.dropoffStopId);
    const newPrices = newSeats.map((ts) => fare + ts.seat.priceExtra);
    const newSubtotal = newPrices.reduce((a, b) => a + b, 0);
    // Giữ nguyên số tiền đã được giảm (không vượt giá mới); khách được hoàn đúng phần tổng tiền giảm đi
    const newDiscount = Math.min(booking.discountAmount, newSubtotal);
    const newTotal = newSubtotal - newDiscount;
    if (newSubtotal > oldSubtotal) {
      throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Ghế hoặc chuyến mới đắt hơn vé cũ. Bản hiện tại chỉ hỗ trợ đổi sang chỗ cùng giá hoặc rẻ hơn.');
    }
    const bad = newSeats.filter((ts, i) => ts.seat.femaleOnly && booking.items[i]?.gender !== Gender.FEMALE);
    if (bad.length) throw new AppException(ErrorCode.FEMALE_ONLY_SEAT, `Ghế ${bad.map((b) => b.seat.code).join(', ')} dành cho nữ`);

    const oldTripId = booking.tripId;
    const oldSeatIds = booking.items.map((i) => i.tripSeat.seatId);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockBooking(tx, booking.id);
        const current = await tx.booking.findUniqueOrThrow({ where: { id: booking.id }, select: { status: true, tripId: true } });
        if (current.status !== BookingStatus.PAID || current.tripId !== oldTripId) {
          throw new AppException(ErrorCode.NOT_CHANGEABLE, 'Vé vừa được thay đổi, vui lòng tải lại trang', HttpStatus.CONFLICT);
        }
        const newIds = newSeats.map((s) => s.id);
        const locked = await tx.$queryRaw<{ status: string }[]>(
          Prisma.sql`SELECT status::text AS status FROM trip_seats WHERE id IN (${Prisma.join(newIds)}) ORDER BY id FOR UPDATE`,
        );
        const span = { from: booking.pickupStop.orderNo, to: booking.dropoffStop.orderNo };
        if (locked.some((x) => x.status === TripSeatStatus.BLOCKED) || (await soldOverlap(tx, newIds, span, booking.id)).size) throw new SeatConflictError();
        await tx.tripSeat.updateMany({ where: { id: { in: newIds } }, data: { status: TripSeatStatus.SOLD, bookingId: booking.id } });
        await tx.bookingItem.deleteMany({ where: { bookingId: booking.id } });
        await tx.bookingItem.createMany({
          data: newSeats.map((ts, i) => ({
            bookingId: booking.id,
            tripSeatId: ts.id,
            price: newPrices[i],
            passengerName: booking.items[i]?.passengerName,
            gender: booking.items[i]?.gender,
            age: booking.items[i]?.age,
          })),
        });
        const diff = oldTotal - newTotal;
        const queued = await this.queueRefund(tx, booking.id, diff, RefundReason.CHANGE_TRIP);
        await tx.booking.update({
          where: { id: booking.id },
          data: {
            tripId: dto.tripId,
            changedFromTripId: oldTripId,
            reminderSentAt: null,
            totalAmount: newTotal,
            discountAmount: newDiscount,
            refundAmount: diff > 0 ? (booking.refundAmount ?? 0) + (queued || diff) : booking.refundAmount,
          },
        });
        await refreshSeats(tx, booking.items.map((i) => i.tripSeatId));
      });
    } catch (e) {
      if (e instanceof SeatConflictError) throw new AppException(ErrorCode.SEAT_TAKEN, 'Có ghế ở chuyến mới vừa được bán', HttpStatus.CONFLICT);
      throw e;
    }
    await this.holds.forceRelease(dto.tripId, dto.seatIds);
    this.gateway.emitSeats(dto.tripId, dto.seatIds, 'SOLD');
    this.gateway.emitSeats(oldTripId, oldSeatIds, 'AVAILABLE');
    this.kickRefunds();
    const updated = await this.prisma.booking.findUniqueOrThrow({ where: { id: booking.id }, include: BOOKING_INCLUDE });
    await this.sendTicketEmail(updated, 'Đổi vé thành công', '<p><b>Vé của bạn đã được đổi sang chuyến mới.</b> Mã vé giữ nguyên.</p>');
    return this.view(updated);
  }

  /** Đánh giá chuyến đi (F20): chỉ vé đã thanh toán, chuyến đã đến nơi, mỗi vé 1 lần */
  async review(code: string, user: AuthUser, dto: ReviewDto) {
    const b = await this.prisma.booking.findUnique({ where: { code: parseTicketCode(code) }, include: { trip: true, review: true } });
    if (!b || b.userId !== user.id) throw notFound('vé');
    if (b.status !== BookingStatus.PAID || b.trip.arriveAt > new Date()) {
      throw new AppException(ErrorCode.REVIEW_NOT_ALLOWED, 'Chỉ đánh giá được sau khi chuyến đi kết thúc', HttpStatus.CONFLICT);
    }
    if (b.review) throw new AppException(ErrorCode.REVIEW_NOT_ALLOWED, 'Bạn đã đánh giá chuyến này rồi', HttpStatus.CONFLICT);
    return this.prisma.review.create({ data: { bookingId: b.id, tripId: b.tripId, userId: user.id, rating: dto.rating, comment: dto.comment } });
  }

  // ---------------- Nhân viên: danh sách hành khách, check-in (F24) ----------------

  async manifest(tripId: number) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, include: { route: true, bus: true } });
    if (!trip) throw notFound('chuyến');
    const items = await this.prisma.bookingItem.findMany({
      where: { booking: { tripId, status: BookingStatus.PAID } },
      include: { tripSeat: { include: { seat: true } }, booking: { include: { pickupStop: true, dropoffStop: true } } },
      orderBy: { tripSeat: { seat: { code: 'asc' } } },
    });
    return {
      trip: { id: trip.id, departAt: trip.departAt, originCity: trip.route.originCity, destinationCity: trip.route.destinationCity, busType: trip.bus.busType, plateNumber: trip.bus.plateNumber },
      total: items.length,
      checkedIn: items.filter((i) => i.checkedInAt).length,
      passengers: items.map((i) => ({
        itemId: i.id,
        code: i.booking.code,
        seat: i.tripSeat.seat.code,
        name: i.passengerName,
        gender: i.gender,
        phone: i.booking.contactPhone,
        channel: i.booking.channel,
        source: i.booking.source,
        pickup: i.booking.pickupStop.name,
        dropoff: i.booking.dropoffStop.name,
        checkedInAt: i.checkedInAt,
      })),
    };
  }

  async checkin(raw: string, tripId: number) {
    const code = parseTicketCode(raw);
    const b = await this.prisma.booking.findUnique({ where: { code }, include: BOOKING_INCLUDE });
    if (!b) throw notFound(`vé ${code}`);
    // Quét nhầm vé của chuyến khác: không ghi lên xe, báo chuyến thật của vé để nhân viên hướng dẫn khách
    if (b.tripId !== tripId) {
      const route = `${b.trip.route.originCity} → ${b.trip.route.destinationCity}`;
      throw new AppException(ErrorCode.WRONG_TRIP, `Vé ${code} thuộc chuyến khác: ${route} lúc ${vnTime(b.trip.departAt)} ${vnDate(b.trip.departAt)}`, HttpStatus.CONFLICT, {
        code,
        trip: { id: b.tripId, departAt: b.trip.departAt, originCity: b.trip.route.originCity, destinationCity: b.trip.route.destinationCity, route, plateNumber: b.trip.bus.plateNumber },
      });
    }
    if (b.status !== BookingStatus.PAID) throw new AppException(ErrorCode.CONFLICT, `Vé ${code} không ở trạng thái đã thanh toán`, HttpStatus.CONFLICT);
    // Chỉ soát trong ngày xe chạy (theo giờ Việt Nam)
    if (vnDate(b.trip.departAt) !== vnDate(new Date())) {
      throw new AppException(ErrorCode.CHECKIN_NOT_OPEN, `Vé ${code} là của chuyến ${vnTime(b.trip.departAt)} ngày ${vnDate(b.trip.departAt)}, chỉ soát được trong ngày xe chạy`, HttpStatus.CONFLICT);
    }
    const already = b.items.every((i) => i.checkedInAt);
    if (!already) await this.prisma.bookingItem.updateMany({ where: { bookingId: b.id, checkedInAt: null }, data: { checkedInAt: new Date() } });
    return { alreadyCheckedIn: already, ticket: this.view(await this.prisma.booking.findUniqueOrThrow({ where: { id: b.id }, include: BOOKING_INCLUDE })) };
  }

  // ---------------- Quản trị ----------------

  private adminWhere(q: ListBookingsQuery): Prisma.BookingWhereInput {
    const s = q.q?.trim();
    return {
      tripId: q.tripId,
      channel: q.channel,
      source: q.source,
      createdAt: {
        gte: q.from ? new Date(`${q.from}T00:00:00+07:00`) : undefined,
        lt: q.to ? new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86_400_000) : undefined,
      },
      OR: s
        ? [{ code: { contains: s.toUpperCase() } }, { contactPhone: { contains: s } }, { contactName: { contains: s, mode: 'insensitive' } }]
        : undefined,
    };
  }

  async adminList(q: ListBookingsQuery) {
    const rows = await this.prisma.booking.findMany({
      where: { ...this.adminWhere(q), status: q.status },
      include: BOOKING_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((b) => this.view(b));
  }

  /** Số đơn và tổng tiền theo từng trạng thái, cùng bộ lọc với danh sách (bỏ qua lọc trạng thái) */
  async adminSummary(q: ListBookingsQuery) {
    const rows = await this.prisma.booking.groupBy({ by: ['status'], where: this.adminWhere(q), _count: true, _sum: { totalAmount: true } });
    return rows.map((r) => ({ status: r.status, count: r._count, amount: r._sum.totalAmount ?? 0 }));
  }

  /** Khóa / mở ghế không bán trên một chuyến (F26) */
  async blockSeat(tripId: number, seatId: number, blocked: boolean) {
    const ts = await this.prisma.tripSeat.findUnique({ where: { tripId_seatId: { tripId, seatId } } });
    if (!ts) throw notFound('ghế của chuyến');
    if (ts.status === TripSeatStatus.SOLD) throw new AppException(ErrorCode.CONFLICT, 'Ghế đã bán, không khóa được', HttpStatus.CONFLICT);
    const status = blocked ? TripSeatStatus.BLOCKED : TripSeatStatus.AVAILABLE;
    await this.prisma.tripSeat.update({ where: { id: ts.id }, data: { status } });
    if (blocked) await this.holds.forceRelease(tripId, [seatId]);
    this.gateway.emitSeats(tripId, [seatId], blocked ? 'SOLD' : 'AVAILABLE');
    return { tripId, seatId, status };
  }

  /** Hủy chuyến (F27): hủy mọi vé, hoàn 100%, gửi email báo khách (khó khăn #6) */
  async cancelTrip(tripId: number) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, include: { route: true } });
    if (!trip) throw notFound('chuyến');
    if (trip.status !== TripStatus.SCHEDULED) throw new AppException(ErrorCode.CONFLICT, 'Chuyến không ở trạng thái có thể hủy', HttpStatus.CONFLICT);
    const bookings = await this.prisma.$transaction(async (tx) => {
      await tx.trip.update({ where: { id: tripId }, data: { status: TripStatus.CANCELLED } });
      // Khóa mọi đơn của chuyến rồi mới đọc: đơn vừa trả tiền vẫn được hoàn, tiền về sau đó sẽ thấy chuyến đã hủy
      await tx.$queryRaw`SELECT id FROM bookings WHERE trip_id = ${tripId} ORDER BY id FOR UPDATE`;
      const bookings = await tx.booking.findMany({
        where: { tripId, status: { in: [BookingStatus.PAID, BookingStatus.PENDING_PAYMENT] } },
        orderBy: { id: 'asc' },
      });
      for (const b of bookings) {
        await this.coupons.release(tx, b);
        const queued = b.status === BookingStatus.PAID ? await this.queueRefund(tx, b.id, b.totalAmount, RefundReason.TRIP_CANCELLED) : 0;
        await tx.booking.update({
          where: { id: b.id },
          data: { status: BookingStatus.CANCELLED, cancelledAt: new Date(), refundAmount: b.status === BookingStatus.PAID ? (b.refundAmount ?? 0) + queued || b.totalAmount : null },
        });
        await tx.payment.updateMany({ where: { bookingId: b.id, status: PaymentStatus.SUCCESS }, data: { status: PaymentStatus.REFUNDED } });
      }
      await tx.tripSeat.updateMany({ where: { tripId, status: TripSeatStatus.SOLD }, data: { status: TripSeatStatus.AVAILABLE, bookingId: null } });
      return bookings;
    }, { maxWait: 10_000, timeout: 60_000 });
    this.kickRefunds();
    let emailed = 0;
    for (const b of bookings) {
      if (!b.contactEmail) continue;
      await this.mail.send({
        to: b.contactEmail,
        subject: `Chuyến xe của bạn đã bị hủy – vé ${b.code}`,
        html: mailLayout(
          'Thông báo hủy chuyến',
          `<p>Xin lỗi ${escapeHtml(b.contactName)}, chuyến <b>${escapeHtml(trip.route.originCity)} → ${escapeHtml(trip.route.destinationCity)}</b> lúc <b>${vnTime(trip.departAt)} ${vnDate(trip.departAt)}</b> đã bị nhà xe hủy.</p>
<p>Vé <b>${b.code}</b> được hoàn <b>${b.status === BookingStatus.PAID ? vnd(b.totalAmount) : '0đ (chưa thanh toán)'}</b> về phương thức đã thanh toán. Bạn có thể đặt chuyến khác trên website.</p>`,
        ),
      });
      emailed++;
    }
    return { tripId, cancelledBookings: bookings.length, emailed };
  }

  /**
   * Dùng cho module thanh toán: lấy giao dịch đang chờ của đơn, chưa có thì tạo mới.
   * Khách đóng trang rồi bấm thanh toán lại sẽ nhận đúng link cũ, nên mỗi đơn chỉ có 1 link còn hiệu lực.
   * Đơn được khóa để bấm nhiều lần cùng lúc cũng không sinh thêm giao dịch.
   */
  async getOrCreatePayment(
    code: string,
    userId: number,
    provider: string,
    makeUrl: (txnRef: string, b: { code: string; totalAmount: number; expiresAt: Date }) => string,
    /** Link cũ chỉ dùng lại khi đúng kiểu thanh toán (ví dụ VNPay QR khác VNPay thẻ) */
    sameKind: (paymentUrl: string) => boolean = () => true,
  ) {
    const found = await this.prisma.booking.findUnique({ where: { code: parseTicketCode(code) } });
    if (!found || found.userId !== userId) throw notFound('vé');
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockBooking(tx, found.id);
        const booking = await tx.booking.findUniqueOrThrow({ where: { id: found.id } });
        if (booking.status !== BookingStatus.PENDING_PAYMENT || booking.expiresAt <= new Date()) {
          throw new AppException(ErrorCode.BOOKING_NOT_PAYABLE, 'Đơn không còn ở trạng thái chờ thanh toán hoặc đã hết hạn', HttpStatus.CONFLICT);
        }
        const olds = await tx.payment.findMany({
          where: { bookingId: booking.id, provider, status: PaymentStatus.PENDING, amount: booking.totalAmount, paymentUrl: { not: null } },
          orderBy: { id: 'desc' },
        });
        const old = olds.find((p) => p.paymentUrl && sameKind(p.paymentUrl));
        if (old?.paymentUrl) return { booking, txnRef: old.txnRef, paymentUrl: old.paymentUrl };

        const txnRef = `${booking.code}-${Date.now()}`;
        const paymentUrl = makeUrl(txnRef, booking);
        await tx.payment.create({ data: { bookingId: booking.id, provider, txnRef, amount: booking.totalAmount, paymentUrl } });
        return { booking, txnRef, paymentUrl };
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  // ---------------- Tác vụ tự động ----------------

  /** F33: mỗi phút gửi email nhắc khách có chuyến khởi hành trong 3 giờ tới */
  @Cron(CronExpression.EVERY_MINUTE)
  async sendReminders() {
    const now = new Date();
    const due = await this.prisma.booking.findMany({
      where: {
        status: BookingStatus.PAID,
        reminderSentAt: null,
        contactEmail: { not: '' },
        trip: { status: TripStatus.SCHEDULED, departAt: { gt: now, lte: new Date(now.getTime() + 3 * 3_600_000) } },
      },
      include: BOOKING_INCLUDE,
      take: 100,
    });
    for (const b of due) {
      await this.mail.send({
        to: b.contactEmail,
        subject: `Nhắc lịch: ${vnTime(b.trip.departAt)} hôm nay xe chạy – vé ${b.code}`,
        html: mailLayout(
          'Nhắc lịch khởi hành',
          `<p>Xin chào ${escapeHtml(b.contactName)}, chuyến <b>${escapeHtml(b.trip.route.originCity)} → ${escapeHtml(b.trip.route.destinationCity)}</b> của bạn khởi hành lúc <b>${vnTime(b.trip.departAt)}</b>.</p>
<p>Điểm đón: <b>${escapeHtml(b.pickupStop.name)}</b> – ${escapeHtml(b.pickupStop.address)}. Vui lòng có mặt trước 30 phút và mang theo mã vé <b>${b.code}</b>.</p>`,
        ),
      });
      await this.prisma.booking.update({ where: { id: b.id }, data: { reminderSentAt: new Date() } });
    }
    return due.length;
  }

  /** Đơn chờ thanh toán quá hạn → EXPIRED (ghế giữ trong Redis tự hết hạn) */
  @Cron(CronExpression.EVERY_MINUTE)
  async expirePending() {
    const now = new Date();
    const due = await this.prisma.booking.findMany({
      where: { status: BookingStatus.PENDING_PAYMENT, expiresAt: { lt: now } },
      select: { id: true, couponId: true },
      take: 500,
    });
    let expired = 0;
    for (const b of due) {
      expired += await this.prisma.$transaction(async (tx) => {
        const r = await tx.booking.updateMany({
          where: { id: b.id, status: BookingStatus.PENDING_PAYMENT, expiresAt: { lt: now } },
          data: { status: BookingStatus.EXPIRED },
        });
        if (r.count) await this.coupons.release(tx, b);
        return r.count;
      });
    }
    return expired;
  }

  // ---------------- Hàm phụ ----------------

  private async findManaged(code: string, user: AuthUser) {
    const booking = await this.prisma.booking.findUnique({ where: { code: parseTicketCode(code) }, include: BOOKING_INCLUDE });
    if (!booking || !this.canManage(booking, user)) throw notFound('vé'); // không tiết lộ vé của người khác có tồn tại
    return booking;
  }

  /**
   * Chuyến còn bán được không. Có pickupStopId thì tính hạn theo đúng điểm đón đó,
   * không có (lúc giữ ghế) thì tính theo điểm đón cuối cùng của tuyến.
   */
  private async assertBookableTrip(tripId: number, pickupStopId?: number) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, include: { route: { include: { stops: true } } } });
    if (!trip) throw notFound('chuyến');
    if (trip.status !== TripStatus.SCHEDULED) {
      throw new AppException(ErrorCode.TRIP_NOT_BOOKABLE, 'Chuyến này đã bị hủy hoặc ngừng bán', HttpStatus.CONFLICT);
    }
    const pickup = pickupStopId ? trip.route.stops.find((s) => s.id === pickupStopId) : undefined;
    const deadline = pickup ? pickupDeadline(trip.departAt, pickup.offsetMinutes) : tripDeadline(trip.departAt, trip.route.stops);
    if (deadline <= new Date()) {
      throw new AppException(
        ErrorCode.TRIP_NOT_BOOKABLE,
        pickup
          ? `Đã hết giờ đặt vé online cho điểm đón ${pickup.name} (ngừng bán trước giờ đón ${BOOKING_CUTOFF_MINUTES} phút). Bạn chọn điểm đón sau hoặc chuyến khác nhé.`
          : `Đã hết giờ đặt vé online cho chuyến này (ngừng bán trước giờ đón ${BOOKING_CUTOFF_MINUTES} phút).`,
        HttpStatus.CONFLICT,
      );
    }
    return trip;
  }

  private async assertStops(routeId: number, pickupId: number, dropoffId: number) {
    const stops = await this.prisma.stop.findMany({ where: { routeId, id: { in: [pickupId, dropoffId] } } });
    const pickup = stops.find((s) => s.id === pickupId);
    const dropoff = stops.find((s) => s.id === dropoffId);
    const ok = pickup && dropoff && pickup.type !== StopType.DROPOFF && dropoff.type !== StopType.PICKUP && pickup.orderNo < dropoff.orderNo;
    if (!ok) throw new AppException(ErrorCode.INVALID_STOP, 'Điểm đón hoặc điểm trả không hợp lệ cho tuyến này');
  }

  private canManage(booking: { userId: number | null }, user: AuthUser) {
    return booking.userId === user.id || user.role === Role.ADMIN || user.role === Role.STAFF;
  }

  private ticketData(b: BookingFull) {
    return {
      code: b.code,
      status: b.status,
      totalAmount: b.totalAmount,
      discountAmount: b.discountAmount,
      contactName: b.contactName,
      contactPhone: b.contactPhone,
      trip: {
        departAt: b.trip.departAt,
        arriveAt: b.trip.arriveAt,
        originCity: b.trip.route.originCity,
        destinationCity: b.trip.route.destinationCity,
        operatorName: b.trip.route.operator.name,
        busType: b.trip.bus.busType,
        plateNumber: b.trip.bus.plateNumber,
      },
      pickupStop: b.pickupStop,
      dropoffStop: b.dropoffStop,
      seats: b.items.map((i) => ({ code: i.tripSeat.seat.code, passengerName: i.passengerName, price: i.price })),
    };
  }

  private view(b: BookingFull, publicView = false) {
    const expired = b.status === BookingStatus.PENDING_PAYMENT && b.expiresAt <= new Date();
    const now = new Date();
    return {
      code: b.code,
      status: expired ? BookingStatus.EXPIRED : b.status,
      channel: b.channel,
      source: b.source,
      subtotal: b.totalAmount + b.discountAmount,
      discountAmount: b.discountAmount,
      couponCode: b.coupon?.code ?? null,
      totalAmount: b.totalAmount,
      refundAmount: b.refundAmount,
      // Từng lần trả tiền lại: khách xem được tiền đã được hoàn tới đâu
      refunds: b.refunds.map((r) => ({ amount: r.amount, reason: r.reason, status: r.status, createdAt: r.createdAt, processedAt: r.processedAt })),
      expiresAt: b.expiresAt,
      createdAt: b.createdAt,
      changedFromTripId: b.changedFromTripId,
      contactName: b.contactName,
      contactPhone: publicView ? maskPhone(b.contactPhone) : b.contactPhone,
      contactEmail: publicView ? undefined : b.contactEmail,
      boarded: b.items.some((i) => i.checkedInAt),
      canChange: b.status === BookingStatus.PAID && !b.items.some((i) => i.checkedInAt) && canChange(b.trip.departAt, now),
      changeRule: `Chỉ đổi được vé đã thanh toán, trước giờ khởi hành ít nhất ${CHANGE_MIN_HOURS} giờ, sang chuyến cùng tuyến`,
      // Phí hủy và tiền hoàn nếu hủy ngay lúc này (để hiện trong hộp xác nhận trước khi hủy)
      cancelQuote: !publicView && b.status === BookingStatus.PAID && b.trip.departAt > now && !b.items.some((i) => i.checkedInAt) ? quoteCancel(b.totalAmount, b.trip.departAt, now) : null,
      canReview: !publicView && b.status === BookingStatus.PAID && b.trip.arriveAt <= now && !b.review,
      review: b.review ? { rating: b.review.rating, comment: b.review.comment } : null,
      trip: {
        id: b.trip.id,
        routeId: b.trip.routeId,
        departAt: b.trip.departAt,
        arriveAt: b.trip.arriveAt,
        originCity: b.trip.route.originCity,
        destinationCity: b.trip.route.destinationCity,
        operatorName: b.trip.route.operator.name,
        busType: b.trip.bus.busType,
        plateNumber: b.trip.bus.plateNumber,
        status: b.trip.status,
      },
      pickupStop: { id: b.pickupStop.id, name: b.pickupStop.name, address: b.pickupStop.address, lat: b.pickupStop.lat, lng: b.pickupStop.lng },
      dropoffStop: { id: b.dropoffStop.id, name: b.dropoffStop.name, address: b.dropoffStop.address, lat: b.dropoffStop.lat, lng: b.dropoffStop.lng },
      seats: b.items.map((i) => ({
        seatId: i.tripSeat.seatId,
        code: i.tripSeat.seat.code,
        passengerName: i.passengerName,
        gender: i.gender,
        age: i.age,
        price: i.price,
        checkedIn: !!i.checkedInAt,
      })),
    };
  }
}
