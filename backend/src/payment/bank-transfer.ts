/**
 * Chuyển khoản ngân hàng bằng mã VietQR (chuẩn EMVCo của NAPAS). App ngân hàng quét mã sẽ điền sẵn
 * ngân hàng, số tài khoản, số tiền và nội dung. Mã được tạo ngay trên máy chủ, không gọi dịch vụ ngoài.
 * Web KHÔNG tự biết tiền đã về: nhân viên/quản trị xem sao kê rồi bấm xác nhận (POST /payments/:id/bank-confirm).
 */

export interface BankAccount {
  /** Mã BIN 6 số của ngân hàng theo NAPAS, ví dụ 970436 (Vietcombank), 970422 (MB), 970407 (Techcombank) */
  bin: string;
  accountNo: string;
  accountName: string;
  bankName: string;
}

/** Đọc cấu hình từ .env. Thiếu hoặc sai dạng thì trả null (tắt chuyển khoản). */
export function bankFromEnv(get: (k: string) => string | undefined): BankAccount | null {
  const bin = (get('BANK_BIN') ?? '').trim();
  const accountNo = (get('BANK_ACCOUNT_NO') ?? '').trim();
  const accountName = (get('BANK_ACCOUNT_NAME') ?? '').trim();
  const bankName = (get('BANK_NAME') ?? '').trim();
  if (!/^\d{6}$/.test(bin) || !/^[0-9A-Za-z]{4,19}$/.test(accountNo) || !accountName || !bankName) return null;
  return { bin, accountNo, accountName: accountName.toUpperCase(), bankName };
}

const tlv = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;

/** CRC-16/CCITT-FALSE (đa thức 0x1021, khởi tạo 0xFFFF) theo chuẩn EMVCo */
export function crc16(data: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(data, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Nội dung chuyển khoản: chỉ chữ không dấu và số, để ngân hàng nào cũng giữ nguyên */
export const transferContent = (bookingCode: string) => `DVX ${bookingCode}`.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 25);

/** Chuỗi VietQR có số tiền (mã động). */
export function vietQrPayload(acc: BankAccount, amount: number, content: string): string {
  const merchant = tlv('00', 'A000000727') + tlv('01', tlv('00', acc.bin) + tlv('01', acc.accountNo)) + tlv('02', 'QRIBFTTA');
  const body =
    tlv('00', '01') +
    tlv('01', '12') +
    tlv('38', merchant) +
    tlv('53', '704') +
    tlv('54', String(Math.round(amount))) +
    tlv('58', 'VN') +
    tlv('62', tlv('08', content)) +
    '6304';
  return body + crc16(body);
}
