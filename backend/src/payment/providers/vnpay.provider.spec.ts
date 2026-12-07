import { pipeSign, vnpSign, VnpayProvider } from './vnpay.provider';

const SECRET = 'KHOA-THU-KHONG-PHAI-KHOA-THAT';
const RES_FIELDS = [
  'vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message', 'vnp_TmnCode', 'vnp_TxnRef', 'vnp_Amount', 'vnp_BankCode',
  'vnp_PayDate', 'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus', 'vnp_OrderInfo',
];

/** Cổng VNPay giả: ghi lại nội dung gửi sang, trả phản hồi đã ký bằng cùng khóa */
function fakeVnpay(code: string, opts: { badSign?: boolean; httpStatus?: number; throws?: boolean } = {}) {
  const sent: Record<string, string>[] = [];
  const http = (async (_url: string, init: { body: string }) => {
    if (opts.throws) throw new Error('ECONNRESET');
    const req = JSON.parse(init.body);
    sent.push(req);
    const res: Record<string, string> = {
      vnp_ResponseId: 'RES1', vnp_Command: 'refund', vnp_ResponseCode: code, vnp_Message: 'msg', vnp_TmnCode: req.vnp_TmnCode,
      vnp_TxnRef: req.vnp_TxnRef, vnp_Amount: req.vnp_Amount, vnp_BankCode: 'NCB', vnp_PayDate: '20261207100000',
      vnp_TransactionNo: '14000001', vnp_TransactionType: req.vnp_TransactionType, vnp_TransactionStatus: '05', vnp_OrderInfo: req.vnp_OrderInfo,
    };
    res.vnp_SecureHash = opts.badSign ? 'sai' : pipeSign(res, RES_FIELDS, SECRET);
    return { ok: (opts.httpStatus ?? 200) < 400, status: opts.httpStatus ?? 200, json: async () => res };
  }) as unknown as typeof fetch;
  return { http, sent };
}

const vnpay = (http: typeof fetch) => new VnpayProvider('TMNTEST1', SECRET, 'https://pay.test/vpcpay.html', 'https://app.test/return', 'https://api.test/transaction', http);
const input = (over: Partial<Parameters<VnpayProvider['refund']>[0]> = {}) => ({
  requestId: 'R1T1',
  txnRef: 'DVX123-1',
  amount: 90_000,
  full: false,
  paidData: { vnp_TransactionNo: '14000000' },
  paymentUrl: 'https://pay.test/vpcpay.html?vnp_Amount=10000000&vnp_CreateDate=20261207093000&vnp_TxnRef=DVX123-1',
  orderInfo: 'Hoan tien ve DVX123',
  createdBy: 'system',
  ...over,
});

describe('VNPay hoàn tiền', () => {
  it('ký đúng thứ tự trường, tiền nhân 100, ngày giao dịch gốc lấy từ link thanh toán', async () => {
    const { http, sent } = fakeVnpay('00');
    const r = await vnpay(http).refund(input());
    expect(r).toMatchObject({ ok: true, providerRef: '14000001' });
    const b = sent[0];
    expect(b).toMatchObject({
      vnp_Command: 'refund', vnp_TmnCode: 'TMNTEST1', vnp_TransactionType: '03', vnp_Amount: '9000000',
      vnp_TransactionNo: '14000000', vnp_TransactionDate: '20261207093000', vnp_TxnRef: 'DVX123-1', vnp_CreateBy: 'system',
    });
    expect(b.vnp_CreateDate).toMatch(/^\d{14}$/);
    const data = [b.vnp_RequestId, '2.1.0', 'refund', 'TMNTEST1', '03', 'DVX123-1', '9000000', '14000000', '20261207093000', 'system', b.vnp_CreateDate, '127.0.0.1', 'Hoan tien ve DVX123'].join('|');
    expect(b.vnp_SecureHash).toBe(vnpSign(data, SECRET));
  });

  it('hoàn toàn bộ dùng loại 02', async () => {
    const { http, sent } = fakeVnpay('00');
    await vnpay(http).refund(input({ full: true }));
    expect(sent[0].vnp_TransactionType).toBe('02');
  });

  it('mã 94 (đã gửi lệnh trước đó) coi như đã nhận', async () => {
    expect((await vnpay(fakeVnpay('94').http).refund(input())).ok).toBe(true);
  });

  it.each([
    ['91', false],
    ['97', false],
    ['99', true],
    ['55', true],
  ])('mã %s: không thành công, thử lại = %s', async (code, retry) => {
    const r = await vnpay(fakeVnpay(code).http).refund(input());
    expect(r).toMatchObject({ ok: false, retry });
    expect(r.message).toContain(code);
  });

  it('phản hồi sai chữ ký không được coi là đã hoàn, không tự thử lại', async () => {
    expect(await vnpay(fakeVnpay('00', { badSign: true }).http).refund(input())).toMatchObject({ ok: false, retry: false });
  });

  it('lỗi mạng hoặc HTTP lỗi: thử lại sau', async () => {
    expect(await vnpay(fakeVnpay('00', { throws: true }).http).refund(input())).toMatchObject({ ok: false, retry: true });
    expect(await vnpay(fakeVnpay('00', { httpStatus: 502 }).http).refund(input())).toMatchObject({ ok: false, retry: true });
  });

  it('thiếu link thanh toán gốc: không gửi', async () => {
    const { http, sent } = fakeVnpay('00');
    expect(await vnpay(http).refund(input({ paymentUrl: null }))).toMatchObject({ ok: false, retry: false });
    expect(sent).toHaveLength(0);
  });
});
