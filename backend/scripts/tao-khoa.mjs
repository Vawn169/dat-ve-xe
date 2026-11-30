// Tạo khóa bí mật ngẫu nhiên cho file .env. Không in khóa ra màn hình.
//   npm run secrets              → chỉ thay khóa còn thiếu, là giá trị mẫu hoặc ngắn hơn 32 ký tự
//   npm run secrets -- --force   → tạo lại cả 3 khóa (mọi người phải đăng nhập lại)
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const FILE = process.env.ENV_FILE ?? '.env';
const KEYS = ['JWT_SECRET', 'PAYMENT_SECRET', 'CHATBOT_TOOL_KEY'];
const force = process.argv.includes('--force');

if (!existsSync(FILE)) {
  console.error(`Chưa có ${FILE}. Sao chép .env.example thành .env trước.`);
  process.exit(1);
}
let text = readFileSync(FILE, 'utf8');
const eol = text.includes('\r\n') ? '\r\n' : '\n';
for (const key of KEYS) {
  const re = new RegExp(`^${key}=([^\\r\\n]*)`, 'm');
  const old = text.match(re)?.[1].trim().replace(/^["']|["']$/g, '') ?? '';
  const weak = old.length < 32 || /doi-thanh|change[-_ ]?me|example|placeholder/i.test(old) || new Set(old).size < 8;
  if (!force && !weak) {
    console.log(`${key}: giữ nguyên (đã đủ mạnh)`);
    continue;
  }
  const line = `${key}="${randomBytes(48).toString('base64url')}"`;
  text = re.test(text) ? text.replace(re, () => line) : `${text.replace(/\s*$/, '')}${eol}${line}${eol}`;
  console.log(`${key}: đã tạo khóa mới`);
}
writeFileSync(FILE, text);
console.log('Xong. Khởi động lại backend để dùng khóa mới.');
