import { validateEnv } from './env.validation';

const strong = (c: string) => `${c}-4f9Kq2Zt7LmX0vBn8RwYc3HsJd6Pg5Ua1Ei`;
const base = {
  DATABASE_URL: 'postgresql://x',
  REDIS_URL: 'redis://x',
  JWT_SECRET: strong('a'),
  PAYMENT_SECRET: strong('b'),
  CHATBOT_TOOL_KEY: strong('c'),
  PAYMENT_PROVIDER: 'mock',
};

describe('Kiểm tra cấu hình khi khởi động', () => {
  it('cấu hình dev với khóa mạnh thì chạy được', () => expect(validateEnv({ ...base })).toBeTruthy());

  it.each(['JWT_SECRET', 'PAYMENT_SECRET', 'CHATBOT_TOOL_KEY'])('3.4: %s là giá trị mẫu, ngắn hoặc lặp ký tự thì từ chối', (key) => {
    for (const bad of ['doi-thanh-chuoi-bi-mat', 'doi-thanh-chuoi-bi-mat-cho-du-dai-hon-32-ky-tu', 'ngan', 'a'.repeat(64)]) {
      expect(() => validateEnv({ ...base, [key]: bad })).toThrow(key);
    }
  });

  it('3.4: ba khóa không được trùng nhau', () => expect(() => validateEnv({ ...base, PAYMENT_SECRET: base.JWT_SECRET })).toThrow('phải khác nhau'));

  it('thông báo lỗi không in giá trị khóa', () => {
    const run = () => validateEnv({ ...base, JWT_SECRET: 'khoa-ngan-bi-mat' });
    expect(run).toThrow();
    expect(run).not.toThrow('khoa-ngan-bi-mat');
  });

  it('phải chọn cổng thanh toán rõ ràng, không tự về cổng giả lập', () => {
    expect(() => validateEnv({ ...base, PAYMENT_PROVIDER: '' })).toThrow('PAYMENT_PROVIDER');
  });

  it.each([
    { NODE_ENV: 'production' },
    { FRONTEND_URL: 'https://datve.example.vn' },
    { APP_URL: 'https://api.datve.example.vn' },
    { FRONTEND_URL: 'https://localhost.evil.vn' },
  ])('cổng giả lập bị chặn trên bản công khai %j', (extra) => {
    expect(() => validateEnv({ ...base, ...extra })).toThrow('mock');
    expect(validateEnv({ ...base, ...extra, ALLOW_PUBLIC_MOCK_PAYMENT: 'true' })).toBeTruthy();
    expect(validateEnv({ ...base, ...extra, PAYMENT_PROVIDER: 'vnpay' })).toBeTruthy();
  });

  it('PAYMENT_PROVIDER=none (chỉ chuyển khoản + tiền mặt): bắt buộc cấu hình tài khoản ngân hàng, chạy được trên bản công khai', () => {
    const bank = { BANK_BIN: '970436', BANK_ACCOUNT_NO: '0123456789', BANK_ACCOUNT_NAME: 'NHA XE', BANK_NAME: 'Vietcombank' };
    expect(() => validateEnv({ ...base, PAYMENT_PROVIDER: 'none', NODE_ENV: 'production' })).toThrow('BANK_');
    expect(() => validateEnv({ ...base, PAYMENT_PROVIDER: 'none', ...bank, BANK_BIN: '12' })).toThrow('BANK_');
    expect(validateEnv({ ...base, PAYMENT_PROVIDER: 'none', NODE_ENV: 'production', ...bank })).toBeTruthy();
  });

  it('PAYMENT_PROVIDER lạ thì báo ngay khi khởi động', () => {
    expect(() => validateEnv({ ...base, PAYMENT_PROVIDER: 'momo' })).toThrow('PAYMENT_PROVIDER');
  });
});
