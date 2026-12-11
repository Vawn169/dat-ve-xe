import { bankFromEnv } from '../payment/bank-transfer';

const REQUIRED = ['DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'PAYMENT_SECRET', 'CHATBOT_TOOL_KEY', 'PAYMENT_PROVIDER'] as const;

/** Các khóa bí mật: ai biết được là giả được token admin, chữ ký thanh toán hoặc gọi API của chatbot */
export const SECRET_KEYS = ['JWT_SECRET', 'PAYMENT_SECRET', 'CHATBOT_TOOL_KEY'] as const;
export const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /doi-thanh|doi_thanh|change[-_ ]?me|your[-_ ]?secret|example|placeholder/i;

export const isWeakSecret = (v: unknown) => {
  const s = String(v ?? '').trim();
  return s.length < MIN_SECRET_LENGTH || PLACEHOLDER.test(s) || new Set(s).size < 8;
};

function isLocalUrl(v: unknown): boolean {
  if (!v) return true; // để trống: dùng mặc định localhost
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(String(v)).hostname);
  } catch {
    return false;
  }
}

/** Dừng server ngay khi khởi động nếu cấu hình thiếu hoặc không an toàn. */
export function validateEnv(config: Record<string, unknown>) {
  const missing = REQUIRED.filter((k) => !config[k]);
  if (missing.length) {
    throw new Error(`Thiếu biến môi trường: ${missing.join(', ')}. Sao chép .env.example thành .env, chạy "npm run secrets" rồi điền các giá trị còn thiếu.`);
  }

  const weak = SECRET_KEYS.filter((k) => isWeakSecret(config[k]));
  if (weak.length) {
    throw new Error(`Khóa bí mật không an toàn: ${weak.join(', ')} (giá trị mẫu, quá đơn giản hoặc ngắn hơn ${MIN_SECRET_LENGTH} ký tự). Chạy "npm run secrets" để tạo khóa mới.`);
  }
  if (new Set(SECRET_KEYS.map((k) => config[k])).size !== SECRET_KEYS.length) {
    throw new Error(`${SECRET_KEYS.join(', ')} phải khác nhau. Chạy "npm run secrets -- --force" để tạo lại.`);
  }

  const providers = ['mock', 'vnpay', 'none'];
  if (!providers.includes(String(config.PAYMENT_PROVIDER))) {
    throw new Error(`PAYMENT_PROVIDER phải là một trong: ${providers.join(', ')}.`);
  }
  // Không có cổng online thì chuyển khoản là cách thanh toán online duy nhất: phải có tài khoản ngân hàng hợp lệ
  if (config.PAYMENT_PROVIDER === 'none' && !bankFromEnv((k) => (config[k] == null ? undefined : String(config[k])))) {
    throw new Error('PAYMENT_PROVIDER=none cần tài khoản nhận chuyển khoản: điền đủ BANK_BIN (6 số), BANK_ACCOUNT_NO, BANK_ACCOUNT_NAME, BANK_NAME.');
  }

  // Cổng giả lập cho phép bấm "thanh toán thành công" mà không mất tiền: không để lọt lên bản công khai
  const isPublic = config.NODE_ENV === 'production' || !isLocalUrl(config.APP_URL) || !isLocalUrl(config.FRONTEND_URL);
  if (config.PAYMENT_PROVIDER === 'mock' && isPublic && config.ALLOW_PUBLIC_MOCK_PAYMENT !== 'true') {
    throw new Error('PAYMENT_PROVIDER=mock (thanh toán giả lập) không được dùng trên bản công khai. Dùng vnpay, hoặc đặt ALLOW_PUBLIC_MOCK_PAYMENT=true nếu đây chỉ là bản demo, không bán vé thật.');
  }
  return config;
}
