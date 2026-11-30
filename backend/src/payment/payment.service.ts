import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { BookingService } from '../booking/booking.service';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly booking: BookingService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async create(bookingCode: string, userId: number, ipAddr: string) {
    const { booking, txnRef, paymentUrl } = await this.booking.getOrCreatePayment(bookingCode, userId, this.provider.name, (ref, b) =>
      this.provider.createPaymentUrl({ txnRef: ref, amount: b.totalAmount, orderInfo: `Thanh toan ve ${b.code}`, ipAddr, expiresAt: b.expiresAt }),
    );
    return { paymentUrl, txnRef, amount: booking.totalAmount, expiresAt: booking.expiresAt, provider: this.provider.name };
  }

  /**
   * Xử lý kết quả cổng thanh toán gửi về. Gọi nhiều lần với cùng giao dịch vẫn cho cùng kết quả (idempotent).
   * Tiền về thì giao hết cho BookingService.settlePayment: ghi giao dịch và đơn trong cùng một transaction.
   */
  async handleCallback(params: Record<string, string>) {
    const result = this.provider.verifyCallback(params);
    const payment = await this.prisma.payment.findUnique({ where: { txnRef: result.txnRef }, include: { booking: true } });
    if (!payment) throw notFound('giao dịch');
    if (payment.amount !== result.amount) {
      throw new AppException(ErrorCode.PAYMENT_AMOUNT_MISMATCH, 'Số tiền không khớp với đơn', HttpStatus.BAD_REQUEST);
    }
    const bookingCode = payment.booking.code;

    if (!result.success) {
      // Đơn vẫn chờ thanh toán: khách có thể thử lại tới khi hết hạn.
      const claimed = await this.prisma.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED, rawData: params as Prisma.InputJsonValue },
      });
      if (claimed.count) return { bookingCode, paymentStatus: PaymentStatus.FAILED };
      const now = await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true } });
      return { bookingCode, paymentStatus: now.status, duplicate: true };
    }

    const r = await this.booking.settlePayment(payment.id, params as Prisma.InputJsonValue);
    if (r.duplicate) this.logger.log(`Bỏ qua callback lặp lại của giao dịch ${payment.txnRef}`);
    return { bookingCode, paymentStatus: r.paymentStatus, bookingStatus: r.booking.status, ...(r.duplicate ? { duplicate: true } : {}) };
  }

  /** Cổng giả lập: chỉ chủ đơn mới được bấm thanh toán cho đơn của mình */
  async assertOwner(txnRef: string, userId: number) {
    const p = await this.prisma.payment.findUnique({ where: { txnRef }, select: { booking: { select: { userId: true } } } });
    if (!p || p.booking.userId !== userId) throw notFound('giao dịch');
  }

  /** Các khoản tiền đã nhận nhưng không dùng cho đơn (trả trùng, đơn đã hủy), phải hoàn riêng cho khách */
  refundDue() {
    return this.prisma.payment.findMany({
      where: { status: PaymentStatus.REFUND_DUE },
      select: {
        id: true, txnRef: true, provider: true, amount: true, paidAt: true,
        booking: { select: { code: true, status: true, contactName: true, contactPhone: true } },
      },
      orderBy: { id: 'asc' },
      take: 200,
    });
  }

  /** Quản trị xác nhận đã chuyển tiền hoàn cho khách (hoàn tự động qua cổng chưa làm) */
  async markRefunded(id: number) {
    const r = await this.prisma.payment.updateMany({ where: { id, status: PaymentStatus.REFUND_DUE }, data: { status: PaymentStatus.REFUNDED } });
    if (!r.count) throw notFound('khoản cần hoàn');
    return { id, status: PaymentStatus.REFUNDED };
  }
}
