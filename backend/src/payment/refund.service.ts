import { HttpStatus, Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PaymentStatus, Prisma, Refund, RefundReason, RefundStatus } from '@prisma/client';
import { BookingService } from '../booking/booking.service';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider';

/** Số lần gửi lệnh hoàn tối đa trước khi chuyển sang cần người xử lý */
export const REFUND_MAX_ATTEMPTS = 5;
/** Giữ chỗ khi đang gửi: tiến trình khác không gửi trùng trong khoảng này */
const CLAIM_MS = 5 * 60_000;

/**
 * Hoàn tiền tự động: yêu cầu hoàn được BookingService ghi cùng transaction với việc hủy/đổi vé,
 * ở đây chỉ việc gửi lệnh sang cổng thanh toán, ghi kết quả, lỗi tạm thời thì thử lại (1, 2, 4, 8 phút).
 * Tiền mặt / chuyển khoản không hoàn qua cổng được: nằm ở trạng thái MANUAL chờ nhân viên trả tay.
 */
@Injectable()
export class RefundService implements OnModuleInit {
  private readonly logger = new Logger(RefundService.name);
  private running: Promise<number> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly booking: BookingService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  /** REFUND_AUTO=false: không tự gửi (kiểm thử gọi processDue khi cần, để kết quả không phụ thuộc thời điểm) */
  private readonly auto = process.env.REFUND_AUTO !== 'false';

  onModuleInit() {
    if (this.auto) this.booking.refundQueued = () => void this.processDue().catch((e) => this.logger.error(`Lượt hoàn tiền lỗi: ${(e as Error).message}`));
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async cron() {
    if (this.auto) await this.processDue();
  }

  /** Gửi mọi yêu cầu hoàn đã tới lượt. Gọi chồng nhau thì dùng chung lượt đang chạy. Trả về số yêu cầu đã xử lý. */
  processDue(): Promise<number> {
    this.running ??= this.runDue().finally(() => (this.running = null));
    return this.running;
  }

  private async runDue() {
    const due = await this.prisma.refund.findMany({
      where: { status: RefundStatus.PENDING, nextTryAt: { lte: new Date() } },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 50,
    });
    let n = 0;
    for (const { id } of due) if (await this.processOne(id)) n++;
    return n;
  }

  /** Gửi một yêu cầu hoàn. Trả về false nếu tiến trình khác đã nhận nó. */
  async processOne(id: number): Promise<boolean> {
    const now = new Date();
    const claimed = await this.prisma.refund.updateMany({
      where: { id, status: RefundStatus.PENDING, nextTryAt: { lte: now } },
      data: { nextTryAt: new Date(now.getTime() + CLAIM_MS), attempts: { increment: 1 } },
    });
    if (!claimed.count) return false;

    const r = await this.prisma.refund.findUniqueOrThrow({ where: { id }, include: { payment: true, booking: { select: { code: true } } } });
    const p = r.payment;
    let result;
    if (p.provider !== this.provider.name) {
      result = { ok: false, retry: false, message: `Giao dịch trả qua "${p.provider}" nhưng cổng đang bật là "${this.provider.name}", cần hoàn tay` };
    } else {
      try {
        const before = await this.prisma.refund.aggregate({ where: { paymentId: p.id, id: { not: r.id }, status: { in: [RefundStatus.SUCCESS, RefundStatus.PENDING] } }, _sum: { amount: true } });
        result = await this.provider.refund({
          requestId: `R${r.id}T${now.getTime()}`,
          txnRef: p.txnRef,
          amount: r.amount,
          full: r.amount === p.amount && !before._sum.amount,
          paidData: p.rawData,
          paymentUrl: p.paymentUrl,
          orderInfo: `Hoan tien ve ${r.booking.code}`,
          createdBy: 'system',
        });
      } catch (e) {
        result = { ok: false, retry: true, message: (e as Error).message };
      }
    }
    await this.record(r, result);
    return true;
  }

  private async record(r: Refund, res: { ok: boolean; retry?: boolean; message: string; providerRef?: string; raw?: unknown }) {
    const raw = res.raw === undefined ? undefined : (res.raw as Prisma.InputJsonValue);
    if (res.ok) {
      await this.prisma.$transaction([
        this.prisma.refund.update({ where: { id: r.id }, data: { status: RefundStatus.SUCCESS, processedAt: new Date(), providerRef: res.providerRef, rawData: raw, lastError: null } }),
        ...this.closeOverpaid(r),
      ]);
      this.logger.log(`Đã hoàn ${r.amount}đ (yêu cầu #${r.id})`);
      return;
    }
    const attempts = r.attempts;
    const giveUp = !res.retry || attempts >= REFUND_MAX_ATTEMPTS;
    await this.prisma.refund.update({
      where: { id: r.id },
      data: {
        status: giveUp ? RefundStatus.FAILED : RefundStatus.PENDING,
        nextTryAt: new Date(Date.now() + 60_000 * 2 ** (attempts - 1)),
        lastError: res.message.slice(0, 500),
        rawData: raw,
      },
    });
    this.logger.warn(`Hoàn tiền #${r.id} lỗi lần ${attempts}: ${res.message}${giveUp ? ' → chờ người xử lý' : ''}`);
  }

  /** Khoản trả thừa được hoàn xong thì giao dịch gốc chuyển REFUND_DUE → REFUNDED */
  private closeOverpaid(r: Refund) {
    return r.reason === RefundReason.OVERPAID
      ? [this.prisma.payment.updateMany({ where: { id: r.paymentId, status: PaymentStatus.REFUND_DUE }, data: { status: PaymentStatus.REFUNDED } })]
      : [];
  }

  list(status?: RefundStatus) {
    return this.prisma.refund.findMany({
      where: status ? { status } : undefined,
      select: {
        id: true, amount: true, reason: true, status: true, attempts: true, lastError: true, providerRef: true, createdAt: true, processedAt: true,
        payment: { select: { provider: true, txnRef: true } },
        booking: { select: { code: true, status: true, contactName: true, contactPhone: true } },
        processedBy: { select: { fullName: true } },
      },
      orderBy: { id: 'desc' },
      take: 200,
    });
  }

  /** Quản trị bấm "Thử lại" cho yêu cầu đã lỗi: đặt lại lượt thử rồi gửi ngay */
  async retry(id: number) {
    const r = await this.prisma.refund.updateMany({
      where: { id, status: RefundStatus.FAILED },
      data: { status: RefundStatus.PENDING, attempts: 0, nextTryAt: new Date() },
    });
    if (!r.count) throw new AppException(ErrorCode.CONFLICT, 'Chỉ thử lại được yêu cầu đang lỗi', HttpStatus.CONFLICT);
    await this.processOne(id);
    return this.get(id);
  }

  /** Nhân viên đã tự trả tiền cho khách (tiền mặt, chuyển khoản, hoặc xử lý trên trang quản lý của cổng) */
  async markDone(id: number, staffId: number, note?: string) {
    const r = await this.prisma.refund.findUnique({ where: { id } });
    if (!r) throw notFound('yêu cầu hoàn tiền');
    const done = await this.prisma.$transaction(async (tx) => {
      const u = await tx.refund.updateMany({
        where: { id, status: { in: [RefundStatus.MANUAL, RefundStatus.FAILED] } },
        data: { status: RefundStatus.SUCCESS, processedAt: new Date(), processedById: staffId, providerRef: note?.trim() || 'Chuyển tay' },
      });
      if (u.count && r.reason === RefundReason.OVERPAID) {
        await tx.payment.updateMany({ where: { id: r.paymentId, status: PaymentStatus.REFUND_DUE }, data: { status: PaymentStatus.REFUNDED } });
      }
      return u.count;
    });
    if (!done) throw new AppException(ErrorCode.CONFLICT, 'Yêu cầu này không ở trạng thái chờ trả tay', HttpStatus.CONFLICT);
    return this.get(id);
  }

  private async get(id: number) {
    const [row] = await this.prisma.refund.findMany({ where: { id }, select: { id: true, status: true, attempts: true, lastError: true, providerRef: true, processedAt: true } });
    return row;
  }
}
