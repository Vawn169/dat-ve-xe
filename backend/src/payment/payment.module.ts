import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BookingModule } from '../booking/booking.module';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { RefundService } from './refund.service';
import { MockPaymentProvider } from './providers/mock.provider';
import { NoGatewayProvider } from './providers/none.provider';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider';
import { VnpayProvider } from './providers/vnpay.provider';

@Module({
  imports: [BookingModule],
  controllers: [PaymentController],
  providers: [
    PaymentService,
    RefundService,
    {
      provide: PAYMENT_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): PaymentProvider => {
        const name = config.getOrThrow<string>('PAYMENT_PROVIDER');
        const appUrl = config.get<string>('APP_URL') ?? 'http://localhost:3000';
        switch (name) {
          case 'none':
            return new NoGatewayProvider();
          case 'mock':
            return new MockPaymentProvider(config.getOrThrow<string>('PAYMENT_SECRET'), appUrl);
          case 'vnpay':
            return new VnpayProvider(
              config.getOrThrow<string>('VNPAY_TMN_CODE'),
              config.getOrThrow<string>('VNPAY_HASH_SECRET'),
              config.get<string>('VNPAY_URL') ?? 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
              `${appUrl}/api/payments/vnpay-return`,
              config.get<string>('VNPAY_API_URL') || 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
            );
          default:
            throw new Error(`PAYMENT_PROVIDER "${name}" chưa được hỗ trợ (mock | vnpay | none)`);
        }
      },
    },
  ],
})
export class PaymentModule {}
