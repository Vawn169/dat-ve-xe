export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface CreatePaymentInput {
  txnRef: string;
  amount: number;
  orderInfo: string;
  ipAddr: string;
  expiresAt?: Date;
  /** VNPay: VNPAYQR (quét QR), VNBANK (thẻ ATM/Internet Banking), INTCARD (thẻ quốc tế). Bỏ trống = khách chọn trên trang VNPay */
  bankCode?: string;
}

export interface VerifiedCallback {
  txnRef: string;
  success: boolean;
  amount: number;
}

export interface RefundInput {
  /** Mã mới cho mỗi lần gửi lệnh hoàn */
  requestId: string;
  /** Mã giao dịch thanh toán gốc của mình (txnRef) */
  txnRef: string;
  amount: number;
  /** true: hoàn toàn bộ số tiền giao dịch gốc; false: hoàn một phần */
  full: boolean;
  /** Dữ liệu cổng gửi về khi thanh toán (lấy mã giao dịch phía cổng) */
  paidData: unknown;
  /** Link thanh toán đã cấp (lấy thời điểm tạo giao dịch gốc) */
  paymentUrl: string | null;
  orderInfo: string;
  createdBy: string;
}

export interface RefundResult {
  ok: boolean;
  /** Lỗi tạm thời (mạng, cổng bận): nên thử lại sau */
  retry?: boolean;
  message: string;
  providerRef?: string;
  raw?: unknown;
}

/**
 * Mỗi cổng thanh toán (mock, VNPay sandbox, MoMo test…) là một class cài interface này.
 * Đổi cổng chỉ cần đổi biến PAYMENT_PROVIDER trong .env, không sửa BookingService.
 */
export interface PaymentProvider {
  readonly name: string;
  /** Trả về URL để chuyển khách sang trang thanh toán */
  createPaymentUrl(input: CreatePaymentInput): string;
  /**
   * Kiểm tra chữ ký dữ liệu cổng thanh toán gửi về. Sai chữ ký → ném lỗi.
   * KHÔNG tin tham số trên URL nếu chưa kiểm tra chữ ký (khó khăn #15).
   */
  verifyCallback(params: Record<string, string>): VerifiedCallback;
  /** Gửi lệnh hoàn tiền cho một giao dịch đã thanh toán qua cổng này */
  refund(input: RefundInput): Promise<RefundResult>;
}
