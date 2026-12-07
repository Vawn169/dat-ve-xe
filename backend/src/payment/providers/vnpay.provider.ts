import { HttpStatus } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { AppException, ErrorCode } from '../../common/errors';
import { CreatePaymentInput, PaymentProvider, RefundInput, RefundResult, VerifiedCallback } from './payment-provider';

/** Sắp xếp tham số theo tên và mã hóa giá trị giống mã mẫu Node.js của VNPay (khoảng trắng → '+'). */
export function vnpSignData(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k]).replace(/%20/g, '+')}`)
    .join('&');
}

export const vnpSign = (data: string, secret: string) => createHmac('sha512', secret).update(Buffer.from(data, 'utf-8')).digest('hex');

/** yyyyMMddHHmmss theo giờ Việt Nam */
export function vnStamp(d: Date): string {
  const v = new Date(d.getTime() + 7 * 3_600_000).toISOString();
  return v.slice(0, 19).replace(/[-:T]/g, '');
}

/** Thứ tự trường ký của API hoàn tiền (tài liệu VNPay "API truy vấn/hoàn tiền", phiên bản 2.1.0) */
const REFUND_SIGN_FIELDS = [
  'vnp_RequestId', 'vnp_Version', 'vnp_Command', 'vnp_TmnCode', 'vnp_TransactionType', 'vnp_TxnRef', 'vnp_Amount',
  'vnp_TransactionNo', 'vnp_TransactionDate', 'vnp_CreateBy', 'vnp_CreateDate', 'vnp_IpAddr', 'vnp_OrderInfo',
];
const REFUND_RESPONSE_SIGN_FIELDS = [
  'vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message', 'vnp_TmnCode', 'vnp_TxnRef', 'vnp_Amount', 'vnp_BankCode',
  'vnp_PayDate', 'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus', 'vnp_OrderInfo',
];
export const pipeSign = (o: Record<string, unknown>, fields: string[], secret: string) =>
  vnpSign(fields.map((f) => (o[f] == null ? '' : String(o[f]))).join('|'), secret);

/** Ý nghĩa mã trả về của API hoàn tiền; retry = lỗi tạm thời, thử lại sau có thể được */
const REFUND_CODES: Record<string, { msg: string; retry: boolean }> = {
  '02': { msg: 'Mã website (TmnCode) không hợp lệ', retry: false },
  '03': { msg: 'Dữ liệu gửi sang sai định dạng', retry: false },
  '91': { msg: 'VNPay không tìm thấy giao dịch cần hoàn', retry: false },
  '95': { msg: 'Giao dịch gốc không thành công, VNPay từ chối hoàn', retry: false },
  '97': { msg: 'Chữ ký không hợp lệ', retry: false },
  '99': { msg: 'Lỗi khác phía VNPay', retry: true },
};

/**
 * Cổng VNPay (môi trường sandbox) – viết theo tài liệu VNPay phiên bản 2.1.0.
 * CHƯA chạy thử với tài khoản sandbox thật: cần VNPAY_TMN_CODE và VNPAY_HASH_SECRET do VNPay cấp.
 */
export class VnpayProvider implements PaymentProvider {
  readonly name = 'vnpay';

  constructor(
    private readonly tmnCode: string,
    private readonly secret: string,
    private readonly payUrl: string,
    private readonly returnUrl: string,
    private readonly apiUrl = 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction',
    private readonly http: typeof fetch = fetch,
  ) {}

  createPaymentUrl(input: CreatePaymentInput & { expiresAt?: Date }): string {
    const now = new Date();
    const params: Record<string, string> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: this.tmnCode,
      vnp_Locale: 'vn',
      vnp_CurrCode: 'VND',
      vnp_TxnRef: input.txnRef,
      vnp_OrderInfo: input.orderInfo,
      vnp_OrderType: 'other',
      vnp_Amount: String(input.amount * 100),
      vnp_ReturnUrl: this.returnUrl,
      vnp_IpAddr: input.ipAddr.replace('::ffff:', '') || '127.0.0.1',
      vnp_CreateDate: vnStamp(now),
      vnp_ExpireDate: vnStamp(input.expiresAt ?? new Date(now.getTime() + 15 * 60_000)),
      ...(input.bankCode ? { vnp_BankCode: input.bankCode } : {}),
    };
    const data = vnpSignData(params);
    return `${this.payUrl}?${data}&vnp_SecureHash=${vnpSign(data, this.secret)}`;
  }

  verifyCallback(query: Record<string, string>): VerifiedCallback {
    const { vnp_SecureHash: given, vnp_SecureHashType: _t, ...rest } = query;
    const vnp = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith('vnp_')));
    const expected = vnpSign(vnpSignData(vnp), this.secret);
    const a = Buffer.from(expected);
    const b = Buffer.from(String(given ?? ''));
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppException(ErrorCode.PAYMENT_INVALID_SIGNATURE, 'Chữ ký VNPay không hợp lệ', HttpStatus.BAD_REQUEST);
    }
    return {
      txnRef: vnp.vnp_TxnRef,
      amount: Number(vnp.vnp_Amount) / 100,
      success: vnp.vnp_ResponseCode === '00' && vnp.vnp_TransactionStatus === '00',
    };
  }

  /**
   * Lệnh hoàn tiền (vnp_Command=refund). VNPay nhận lệnh rồi mới chuyển tiền về ngân hàng của khách.
   * CHƯA chạy thử với sandbox thật. Hai điểm tài liệu không nói rõ: vnp_Amount nhân 100 như lúc thanh toán,
   * và khi thiếu vnp_TransactionNo thì để chuỗi rỗng ở vị trí đó trong chuỗi ký.
   */
  async refund(input: RefundInput): Promise<RefundResult> {
    const paid = (input.paidData ?? {}) as Record<string, unknown>;
    const created = input.paymentUrl ? new URL(input.paymentUrl).searchParams.get('vnp_CreateDate') : null;
    if (!created) return { ok: false, retry: false, message: 'Không tìm thấy thời điểm tạo giao dịch gốc (vnp_CreateDate)' };
    const body: Record<string, string> = {
      vnp_RequestId: input.requestId.slice(0, 32),
      vnp_Version: '2.1.0',
      vnp_Command: 'refund',
      vnp_TmnCode: this.tmnCode,
      vnp_TransactionType: input.full ? '02' : '03',
      vnp_TxnRef: input.txnRef,
      vnp_Amount: String(input.amount * 100),
      vnp_TransactionNo: paid.vnp_TransactionNo == null ? '' : String(paid.vnp_TransactionNo),
      vnp_TransactionDate: created,
      vnp_CreateBy: input.createdBy,
      vnp_CreateDate: vnStamp(new Date()),
      vnp_IpAddr: '127.0.0.1',
      vnp_OrderInfo: input.orderInfo,
    };
    if (!body.vnp_TransactionNo) delete body.vnp_TransactionNo;
    body.vnp_SecureHash = pipeSign(body, REFUND_SIGN_FIELDS, this.secret);

    let res: Record<string, unknown>;
    try {
      const r = await this.http(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      if (!r.ok) return { ok: false, retry: true, message: `VNPay trả HTTP ${r.status}` };
      res = (await r.json()) as Record<string, unknown>;
    } catch (e) {
      return { ok: false, retry: true, message: `Không gọi được VNPay: ${(e as Error).message}` };
    }

    // Kiểm tra chữ ký phản hồi: phản hồi giả mạo không được coi là đã hoàn
    const a = Buffer.from(pipeSign(res, REFUND_RESPONSE_SIGN_FIELDS, this.secret));
    const b = Buffer.from(String(res.vnp_SecureHash ?? ''));
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { ok: false, retry: false, message: 'Chữ ký phản hồi VNPay không hợp lệ, cần kiểm tra trên trang quản lý VNPay', raw: res };
    }
    const code = String(res.vnp_ResponseCode ?? '');
    const providerRef = res.vnp_TransactionNo == null ? undefined : String(res.vnp_TransactionNo);
    // 94: lệnh hoàn cho giao dịch này đã được gửi trước đó và VNPay đang xử lý → coi như đã nhận
    if (code === '00' || code === '94') return { ok: true, message: code === '00' ? 'VNPay đã nhận lệnh hoàn' : 'VNPay đang xử lý lệnh hoàn gửi trước đó', providerRef, raw: res };
    const known = REFUND_CODES[code];
    return { ok: false, retry: known?.retry ?? true, message: `VNPay ${code}: ${known?.msg ?? String(res.vnp_Message ?? 'không rõ lỗi')}`, raw: res };
  }
}
