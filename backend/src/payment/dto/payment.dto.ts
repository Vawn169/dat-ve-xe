import { IsIn, IsNumberString, IsOptional, IsString, Length } from 'class-validator';

export class CreatePaymentDto {
  @IsString() @Length(6, 20) bookingCode: string;
  /** gateway = cổng đang bật (VNPay, hoặc giả lập khi phát triển); bank = chuyển khoản QR ngân hàng. Mặc định gateway. */
  @IsOptional() @IsIn(['gateway', 'bank']) method?: 'gateway' | 'bank';
  /** Chỉ với VNPay: VNPAYQR | VNBANK | INTCARD. Bỏ trống = chọn trên trang VNPay. */
  @IsOptional() @IsIn(['VNPAYQR', 'VNBANK', 'INTCARD']) bankCode?: 'VNPAYQR' | 'VNBANK' | 'INTCARD';
}

export class MockPayQuery {
  @IsString() txnRef: string;
  @IsNumberString() amount: string;
  /** success = giả lập thanh toán thành công, fail = thất bại */
  @IsIn(['success', 'fail']) result: 'success' | 'fail';
}
