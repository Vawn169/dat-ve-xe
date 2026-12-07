import { ApiPropertyOptional } from '@nestjs/swagger';
import { RefundStatus } from '@prisma/client';
import { IsEnum, IsIn, IsNumberString, IsOptional, IsString, Length, MaxLength } from 'class-validator';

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

export class RefundListQuery {
  @ApiPropertyOptional({ enum: RefundStatus })
  @IsOptional()
  @IsEnum(RefundStatus)
  status?: RefundStatus;
}

export class RefundDoneDto {
  /** Ghi chú: số giao dịch chuyển khoản, "trả tiền mặt tại quầy"… */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
