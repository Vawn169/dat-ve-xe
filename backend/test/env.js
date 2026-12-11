// Môi trường cho kiểm thử tích hợp. Đặt trước khi nạp AppModule nên không bị file .env ghi đè.
const { randomBytes } = require('crypto');

const url = process.env.TEST_DATABASE_URL ?? 'postgresql://datve:datve@localhost:5432/datve_test?schema=public';
if (!new URL(url).pathname.endsWith('_test')) {
  throw new Error('Kiểm thử tích hợp chỉ chạy trên database có tên kết thúc bằng "_test" (đặt qua TEST_DATABASE_URL).');
}
const secret = () => randomBytes(32).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: url,
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/9',
  JWT_SECRET: secret(),
  PAYMENT_SECRET: secret(),
  CHATBOT_TOOL_KEY: secret(),
  PAYMENT_PROVIDER: 'mock',
  DISABLE_THROTTLE: 'true',
  // Hoàn tiền chỉ chạy khi kiểm thử gọi RefundService.processDue (không chạy ngầm làm kết quả lúc có lúc không)
  REFUND_AUTO: 'false',
  // Không tự tạo chuyến khi khởi động (kiểm thử gọi CatalogService.autoGenerateTrips trực tiếp)
  AUTO_TRIP_DAYS: '0',
  APP_URL: 'http://localhost:3000',
  FRONTEND_URL: 'http://localhost:5173',
  // Không gọi dịch vụ ngoài khi kiểm thử
  SMTP_HOST: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  GOOGLE_CLIENT_ID: 'test-google-client',
  FACEBOOK_APP_ID: 'test-fb-app',
  FACEBOOK_APP_SECRET: 'test-fb-secret',
  // Tài khoản ngân hàng GIẢ chỉ để kiểm thử chuyển khoản (không phải tài khoản thật)
  BANK_BIN: '970436',
  BANK_ACCOUNT_NO: '0000000000',
  BANK_ACCOUNT_NAME: 'Tai Khoan Kiem Thu',
  BANK_NAME: 'Ngan hang thu',
});
