import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Ip, Param, Post, Query, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/decorators/auth.decorators';
import { AppException, ErrorCode } from '../common/errors';
import { ParseIdPipe } from '../common/validation';
import { CreatePaymentDto, MockPayQuery, RefundDoneDto, RefundListQuery } from './dto/payment.dto';
import { PaymentService } from './payment.service';
import { RefundService } from './refund.service';
import { MockPaymentProvider } from './providers/mock.provider';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider';

@ApiTags('Thanh toán')
@ApiBearerAuth()
@Controller('payments')
export class PaymentController {
  private readonly frontendUrl: string;

  constructor(
    private readonly payments: PaymentService,
    private readonly refunds: RefundService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    config: ConfigService,
  ) {
    this.frontendUrl = config.get<string>('FRONTEND_URL') ?? 'http://localhost:5173';
  }

  /** Các cách thanh toán đang bật (cổng VNPay/giả lập, chuyển khoản QR ngân hàng) */
  @Public()
  @Get('methods')
  methods() {
    return this.payments.methods();
  }

  /** Tạo giao dịch: cổng (trả URL chuyển sang VNPay) hoặc chuyển khoản (trả mã VietQR) */
  @Post()
  create(@Body() dto: CreatePaymentDto, @CurrentUser() user: AuthUser, @Ip() ip: string) {
    return this.payments.create(dto.bookingCode, user.id, ip, dto.method, dto.bankCode);
  }

  /** Chuyển khoản đang chờ đối chiếu sao kê */
  @Roles(Role.STAFF, Role.ADMIN)
  @Get('bank-pending')
  bankPending() {
    return this.payments.bankPending();
  }

  /** Nhân viên xác nhận tiền chuyển khoản đã về tài khoản → giao vé */
  @Roles(Role.STAFF, Role.ADMIN)
  @HttpCode(200)
  @Post(':id/bank-confirm')
  bankConfirm(@Param('id', ParseIdPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.payments.confirmBank(id, user.id);
  }

  /** Khoản tiền đã nhận nhưng phải hoàn riêng (khách trả trùng, đơn đã hủy) */
  @Roles(Role.ADMIN)
  @Get('refund-due')
  refundDue() {
    return this.payments.refundDue();
  }

  /** Xác nhận đã chuyển tiền hoàn cho khách (cách cũ, theo mã giao dịch) */
  @Roles(Role.ADMIN)
  @HttpCode(200)
  @Post(':id/refunded')
  markRefunded(@Param('id', ParseIdPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.payments.markRefunded(id, user.id);
  }

  /** Các yêu cầu hoàn tiền (tự động qua cổng hoặc chờ trả tay) */
  @Roles(Role.STAFF, Role.ADMIN)
  @Get('refunds')
  listRefunds(@Query() q: RefundListQuery) {
    return this.refunds.list(q.status);
  }

  /** Gửi lại lệnh hoàn đã lỗi */
  @Roles(Role.ADMIN)
  @HttpCode(200)
  @Post('refunds/:id/retry')
  retryRefund(@Param('id', ParseIdPipe) id: number) {
    return this.refunds.retry(id);
  }

  /** Nhân viên đã tự trả tiền cho khách (tiền mặt, chuyển khoản) */
  @Roles(Role.STAFF, Role.ADMIN)
  @HttpCode(200)
  @Post('refunds/:id/done')
  refundDone(@Param('id', ParseIdPipe) id: number, @Body() dto: RefundDoneDto, @CurrentUser() user: AuthUser) {
    return this.refunds.markDone(id, user.id, dto.note);
  }

  /** Callback chung (cổng giả lập) */
  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string>) {
    return this.payments.handleCallback(query);
  }

  /** VNPay chuyển khách về đây sau khi thanh toán → xử lý rồi chuyển sang trang kết quả của frontend */
  @Public()
  @Get('vnpay-return')
  async vnpayReturn(@Query() query: Record<string, string>, @Res() res: Response) {
    let status = 'failed';
    let code = '';
    try {
      const r = await this.payments.handleCallback(query);
      code = r.bookingCode;
      // Tiền đã về nhưng không giao được vé: không được báo "chưa thanh toán" để khách trả thêm lần nữa
      if (r.paymentStatus === 'REFUND_DUE' || r.paymentStatus === 'REFUNDED' || ('bookingStatus' in r && r.bookingStatus === 'NEEDS_REFUND')) status = 'refund';
      else status = r.paymentStatus === 'SUCCESS' ? 'success' : 'failed';
    } catch {
      status = 'error';
    }
    res.redirect(`${this.frontendUrl}/thanh-toan/ket-qua?${new URLSearchParams({ code, status })}`);
  }

  /** VNPay gọi máy chủ–máy chủ (IPN). Phải trả về đúng định dạng { RspCode, Message } của VNPay. */
  @Public()
  @Get('vnpay-ipn')
  async vnpayIpn(@Query() query: Record<string, string>, @Res() res: Response) {
    try {
      const r = await this.payments.handleCallback(query);
      res.json(r.duplicate ? { RspCode: '02', Message: 'Order already confirmed' } : { RspCode: '00', Message: 'Confirm Success' });
    } catch (e) {
      const code = e instanceof AppException ? e.code : '';
      const map: Record<string, string> = {
        [ErrorCode.PAYMENT_INVALID_SIGNATURE]: '97',
        [ErrorCode.NOT_FOUND]: '01',
        [ErrorCode.PAYMENT_AMOUNT_MISMATCH]: '04',
      };
      res.json({ RspCode: map[code] ?? '99', Message: 'Error' });
    }
  }

  /**
   * CHỈ DÙNG KHI PAYMENT_PROVIDER=mock: giả lập khách trả tiền thành công/thất bại.
   * Phải đăng nhập và là chủ đơn. Cổng mock bị chặn trên bản công khai (config/env.validation.ts).
   * Ví dụ: GET /api/payments/mock/pay?txnRef=...&amount=...&result=success
   */
  @Get('mock/pay')
  async mockPay(@Query() q: MockPayQuery, @CurrentUser() user: AuthUser) {
    if (!(this.provider instanceof MockPaymentProvider)) {
      throw new AppException(ErrorCode.NOT_FOUND, 'Không có chức năng này', HttpStatus.NOT_FOUND);
    }
    await this.payments.assertOwner(q.txnRef, user.id);
    const status = q.result === 'success' ? 'success' : 'fail';
    const amount = Number(q.amount);
    return this.payments.handleCallback({
      txnRef: q.txnRef,
      amount: String(amount),
      status,
      signature: this.provider.sign(q.txnRef, amount, status),
    });
  }
}
