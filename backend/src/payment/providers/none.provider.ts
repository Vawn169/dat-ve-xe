import { HttpStatus } from '@nestjs/common';
import { AppException, ErrorCode } from '../../common/errors';
import { CreatePaymentInput, PaymentProvider, RefundResult, VerifiedCallback } from './payment-provider';

/**
 * PAYMENT_PROVIDER=none: không dùng cổng thanh toán online (nhà xe chỉ nhận chuyển khoản VietQR + tiền mặt tại quầy).
 * Code VNPay vẫn giữ, bật lại chỉ cần đổi biến môi trường.
 */
export class NoGatewayProvider implements PaymentProvider {
  readonly name = 'none';

  createPaymentUrl(_input: CreatePaymentInput): string {
    throw new AppException(ErrorCode.NOT_FOUND, 'Chưa bật thanh toán online, vui lòng chọn chuyển khoản', HttpStatus.NOT_FOUND);
  }

  verifyCallback(_params: Record<string, string>): VerifiedCallback {
    throw new AppException(ErrorCode.NOT_FOUND, 'Chưa bật thanh toán online', HttpStatus.NOT_FOUND);
  }

  async refund(): Promise<RefundResult> {
    return { ok: false, retry: false, message: 'Không có cổng thanh toán online, cần hoàn tay' };
  }
}
