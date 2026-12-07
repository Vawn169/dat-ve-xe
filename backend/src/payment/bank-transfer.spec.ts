import { bankFromEnv, crc16, transferContent, vietQrPayload } from './bank-transfer';

const acc = { bin: '970436', accountNo: '0123456789', accountName: 'NGUYEN VAN A', bankName: 'Vietcombank' };

describe('Chuyển khoản VietQR', () => {
  it('CRC-16/CCITT-FALSE đúng giá trị kiểm tra chuẩn ("123456789" → 29B1)', () => {
    expect(crc16('123456789')).toBe('29B1');
  });

  it('chuỗi QR có đủ trường theo chuẩn EMVCo/NAPAS và mã kiểm tra khớp', () => {
    const p = vietQrPayload(acc, 320000, 'DVX VEVEH8U9MZ');
    expect(p.startsWith('000201010212')).toBe(true); // phiên bản 01, mã động 12 (có số tiền)
    expect(p).toContain('0010A000000727'); // định danh NAPAS
    expect(p).toContain('0006970436'); // mã ngân hàng
    expect(p).toContain('01100123456789'); // số tài khoản
    expect(p).toContain('0208QRIBFTTA'); // chuyển khoản tới tài khoản
    expect(p).toContain('5303704'); // VND
    expect(p).toContain('5406320000'); // số tiền
    expect(p).toContain('5802VN');
    expect(p).toContain('62180814DVX VEVEH8U9MZ'); // nội dung chuyển khoản
    expect(p.slice(-8, -4)).toBe('6304');
    expect(p.slice(-4)).toBe(crc16(p.slice(0, -4)));
  });

  it('nội dung chuyển khoản chỉ có chữ không dấu và số', () => {
    expect(transferContent('VEABC123')).toBe('DVX VEABC123');
    expect(transferContent('VE-Đ/1')).toBe('DVX VE1');
  });

  it('thiếu hoặc sai cấu hình thì tắt chuyển khoản', () => {
    const env = (o: Record<string, string>) => (k: string) => o[k];
    const ok = { BANK_BIN: '970436', BANK_ACCOUNT_NO: '0123456789', BANK_ACCOUNT_NAME: 'Nguyen Van A', BANK_NAME: 'Vietcombank' };
    expect(bankFromEnv(env(ok))?.accountName).toBe('NGUYEN VAN A');
    expect(bankFromEnv(env({ ...ok, BANK_BIN: '' }))).toBeNull();
    expect(bankFromEnv(env({ ...ok, BANK_BIN: '97043' }))).toBeNull();
    expect(bankFromEnv(env({ ...ok, BANK_ACCOUNT_NO: '12 34' }))).toBeNull();
    expect(bankFromEnv(env({ ...ok, BANK_NAME: '' }))).toBeNull();
  });
});
