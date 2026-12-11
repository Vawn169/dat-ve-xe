import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as QRCode from 'qrcode';
import { PaymentStatus, Prisma } from '@prisma/client';
import { BookingService } from '../booking/booking.service';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { BankAccount, bankFromEnv, transferContent, vietQrPayload } from './bank-transfer';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly bank: BankAccount | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly booking: BookingService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    config: ConfigService,
  ) {
    this.bank = bankFromEnv((k) => config.get<string>(k));
  }

  /** Các cách thanh toán đang bật, để giao diện chỉ hiện những cách dùng được */
  methods() {
    return { gateway: this.provider.name, bank: this.bank ? { bankName: this.bank.bankName } : null };
  }

  async create(bookingCode: string, userId: number, ipAddr: string, method: 'gateway' | 'bank' = 'gateway', bankCode?: string) {
    if (method === 'bank') return this.createBank(bookingCode, userId);
    if (this.provider.name === 'none') {
      throw new AppException(ErrorCode.NOT_FOUND, 'Chưa bật thanh toán online, vui lòng chọn chuyển khoản', HttpStatus.NOT_FOUND);
    }
    const code = this.provider.name === 'vnpay' ? bankCode : undefined;
    const { booking, txnRef, paymentUrl } = await this.booking.getOrCreatePayment(
      bookingCode,
      userId,
      this.provider.name,
      (ref, b) => this.provider.createPaymentUrl({ txnRef: ref, amount: b.totalAmount, orderInfo: `Thanh toan ve ${b.code}`, ipAddr, expiresAt: b.expiresAt, bankCode: code }),
      (url) => (code ? url.includes(`vnp_BankCode=${code}&`) : !url.includes('vnp_BankCode=')),
    );
    return { method: 'gateway' as const, paymentUrl, txnRef, amount: booking.totalAmount, expiresAt: booking.expiresAt, provider: this.provider.name };
  }

  /** Chuyển khoản QR ngân hàng: tạo giao dịch chờ, trả mã VietQR để khách quét bằng app ngân hàng */
  private async createBank(bookingCode: string, userId: number) {
    const bank = this.bank;
    if (!bank) throw new AppException(ErrorCode.NOT_FOUND, 'Chưa bật thanh toán chuyển khoản', HttpStatus.NOT_FOUND);
    const { booking, txnRef } = await this.booking.getOrCreatePayment(bookingCode, userId, 'bank', (_ref, b) => `bank:${b.code}`);
    const content = transferContent(booking.code);
    const qr = await QRCode.toDataURL(vietQrPayload(bank, booking.totalAmount, content), { margin: 1, width: 320 });
    return {
      method: 'bank' as const,
      txnRef,
      amount: booking.totalAmount,
      expiresAt: booking.expiresAt,
      bank: { bankName: bank.bankName, accountNo: bank.accountNo, accountName: bank.accountName },
      content,
      qr,
    };
  }

  /** Giao dịch chuyển khoản đang chờ nhân viên đối chiếu sao kê */
  bankPending() {
    return this.prisma.payment.findMany({
      where: { provider: 'bank', status: PaymentStatus.PENDING },
      select: {
        id: true, txnRef: true, amount: true, createdAt: true,
        booking: { select: { code: true, status: true, expiresAt: true, contactName: true, contactPhone: true } },
      },
      orderBy: { id: 'asc' },
      take: 200,
    });
  }

  /** Nhân viên xác nhận đã thấy tiền về tài khoản (đúng số tiền, đúng nội dung) → giao vé như cổng thanh toán báo thành công */
  async confirmBank(id: number, staffId: number) {
    const p = await this.prisma.payment.findUnique({ where: { id }, include: { booking: { select: { code: true } } } });
    if (!p || p.provider !== 'bank') throw notFound('giao dịch chuyển khoản');
    if (p.status !== PaymentStatus.PENDING) throw new AppException(ErrorCode.CONFLICT, 'Giao dịch này đã được xử lý', HttpStatus.CONFLICT);
    const r = await this.booking.settlePayment(p.id, { confirmedBy: staffId, confirmedAt: new Date().toISOString() });
    this.logger.log(`Nhân viên #${staffId} xác nhận chuyển khoản ${p.txnRef}`);
    return { bookingCode: p.booking.code, paymentStatus: r.paymentStatus, bookingStatus: r.booking.status };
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

  /** Cách cũ (giữ cho ứng dụng gọi theo mã giao dịch): đã trả tay khoản trả thừa. Trang quản trị nay dùng /payments/refunds. */
  async markRefunded(id: number, staffId?: number) {
    const ok = await this.prisma.$transaction(async (tx) => {
      const r = await tx.payment.updateMany({ where: { id, status: PaymentStatus.REFUND_DUE }, data: { status: PaymentStatus.REFUNDED } });
      if (r.count) {
        await tx.refund.updateMany({
          where: { paymentId: id, reason: 'OVERPAID', status: { not: 'SUCCESS' } },
          data: { status: 'SUCCESS', processedAt: new Date(), processedById: staffId, providerRef: 'Chuyển tay' },
        });
      }
      return r.count;
    });
    if (!ok) throw notFound('khoản cần hoàn');
    return { id, status: PaymentStatus.REFUNDED };
  }
}
