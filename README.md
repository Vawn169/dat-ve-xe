# Website đặt vé xe khách liên tỉnh – Backend

NestJS + Prisma (PostgreSQL) + Redis (giữ ghế) + Socket.IO (cập nhật ghế realtime).

## Chạy trên máy dev

Cần: Node.js 22, Docker.

```bash
docker compose up -d
cd backend
cp .env.example .env
npm install
npm run secrets
npx prisma migrate deploy
npm run db:seed
npm run start:dev
```

Nếu máy chưa có Docker Compose (`docker compose` báo "unknown command"), thay dòng đầu bằng 2 lệnh:

```bash
docker run -d --name datve-pg -e POSTGRES_USER=datve -e POSTGRES_PASSWORD=datve -e POSTGRES_DB=datve -p 5432:5432 -v datve-pgdata:/var/lib/postgresql/data postgres:16
docker run -d --name datve-redis -p 6379:6379 redis:7
```

- API: http://localhost:3000/api
- Tài liệu API (Swagger, thử gọi trực tiếp): http://localhost:3000/api/docs
- Kiểm tra server + database: http://localhost:3000/api/health
- Tài khoản mẫu sau khi seed: `admin@example.com`, `staff@example.com`, `khach@example.com` – mật khẩu là `SEED_PASSWORD` trong `.env`.

### Khóa bí mật (bắt buộc)

- `npm run secrets` tự sinh `JWT_SECRET`, `PAYMENT_SECRET`, `CHATBOT_TOOL_KEY` ngẫu nhiên vào `.env` (không in ra màn hình, chỉ thay khóa còn trống hoặc yếu).
- Server **không khởi động** nếu khóa thiếu, ngắn hơn 32 ký tự, trùng giá trị mẫu, quá dễ đoán hoặc giống nhau.
- **Mỗi nơi triển khai phải có bộ khóa riêng.** Không chép `.env` giữa các máy, không gửi qua chat, không commit. Nghi bị lộ thì chạy `npm run secrets -- --force` rồi khởi động lại server; mọi người phải đăng nhập lại.
- Cổng thanh toán giả lập (`PAYMENT_PROVIDER=mock`) bị chặn khi `NODE_ENV=production` hoặc `APP_URL`/`FRONTEND_URL` không phải localhost, vì ai cũng "trả tiền" được mà không mất tiền. Chỉ đặt `ALLOW_PUBLIC_MOCK_PAYMENT=true` khi demo, không dùng để bán vé thật.

### Cập nhật bản mới về máy đã cài sẵn

```bash
cd backend
npm install
npm run secrets
npx prisma migrate deploy
npx prisma generate
```

Sao lưu database trước khi chạy migration, rồi khởi động lại server.

### Chạy frontend (mở terminal thứ hai, backend phải đang chạy)

```bash
cd frontend
npm install
npm run dev
```

Mở http://localhost:5173 – frontend tự chuyển các lời gọi `/api` và Socket.IO sang backend ở cổng 3000.

Frontend: React + Vite + Ant Design, các trang trong `frontend/src/pages`:
trang chủ (`Home`), kết quả tìm chuyến + sơ đồ ghế (`SearchResults`, `components/SeatSelector`),
thông tin hành khách (`Checkout`), thanh toán giả lập (`MockPay`), vé của tôi (`MyTickets`), tra cứu vé (`Lookup`).

## Cấu trúc backend

```
backend/
├── prisma/
│   ├── schema.prisma        # Toàn bộ bảng CSDL
│   ├── migrations/          # Lịch sử thay đổi bảng (commit lên git)
│   └── seed.ts              # Dữ liệu mẫu
├── scripts/
│   └── concurrency-hold.ts  # Kiểm thử N người cùng giữ 1 ghế
└── src/
    ├── main.ts              # Khởi động, Swagger, validate, định dạng phản hồi
    ├── app.module.ts        # Ghép module, guard toàn cục, /api/health
    ├── common/              # Dùng chung: mã lỗi, filter, interceptor, guard, decorator
    ├── config/              # Kiểm tra biến môi trường
    ├── prisma/  redis/      # Kết nối PostgreSQL, Redis
    ├── auth/                # Đăng ký, đăng nhập, JWT                 (TV3)
    ├── catalog/             # Tuyến, điểm đón/trả, xe, sơ đồ ghế, chuyến, tìm chuyến
    ├── booking/             # Sơ đồ ghế, giữ ghế, đặt vé, tra cứu, hủy vé
    ├── payment/             # Tạo thanh toán, callback, cổng giả lập (mock)
    ├── realtime/            # Socket.IO namespace /seats
    └── chatbot-tools/       # API chỉ đọc cho chatbot: tra chuyến, tra vé, chính sách (TV3 gọi)
```

## Quy ước chung (cả nhóm phải theo)

**Phản hồi API**

- Thành công: `{ "success": true, "data": ... }`
- Lỗi: `{ "success": false, "error": { "code": "SEAT_TAKEN", "message": "...", "details": ... } }`
- Frontend/chatbot xử lý theo `error.code`. Danh sách mã: `backend/src/common/errors.ts`. Ném lỗi bằng `new AppException(ErrorCode.X, 'thông báo tiếng Việt', HttpStatus.Y)`.

**Xác thực**

- Mọi API mặc định cần đăng nhập (header `Authorization: Bearer <token>`).
- API công khai thêm `@Public()`; API chỉ cho admin thêm `@Roles(Role.ADMIN)`.
- API cho chatbot gửi header `x-tool-key`.

**Database**

- Không sửa bảng bằng tay. Sửa `schema.prisma` rồi chạy `npx prisma migrate dev --name ten-thay-doi`, commit cả thư mục migration.
- Bảng/cột trong PostgreSQL dạng `snake_case`, trong code dạng `camelCase`.
- Thời gian lưu UTC, hiển thị giờ Việt Nam. Tiền là số nguyên VNĐ.
- PR có migration phải được người phụ trách database duyệt.

**Đặt tên nhánh và commit**

- Nhánh: `feature/<số-issue>-<mô-tả>`, `fix/<số-issue>-<mô-tả>`. Ví dụ `feature/12-giu-ghe`.
- Commit: `feat(booking): giữ ghế bằng Redis`, `fix(auth): ...`, `docs: ...`.

## Quy trình làm việc với Git

```bash
git switch develop
git pull
git switch -c feature/12-ten-tinh-nang
# ... code, commit ...
git fetch origin
git rebase origin/develop
git push -u origin feature/12-ten-tinh-nang
```

Mở Pull Request vào `develop`, điền mẫu PR, chờ CI xanh và 1 người duyệt → **Squash and merge**. Cuối mỗi tuần gộp `develop` vào `main` và gắn tag `v0.x`.

## Luồng đặt vé (cho frontend)

1. `GET /api/trips?from=Hồ Chí Minh&to=Đà Lạt&date=2026-12-01` – tìm chuyến
2. `GET /api/trips/:id/seats` – sơ đồ ghế (AVAILABLE / HELD / HELD_BY_ME / SOLD)
3. Socket.IO: kết nối `/seats`, `emit('join', { tripId })`, nghe `seats:update`
4. `POST /api/trips/:id/holds` `{ seatIds }` – giữ ghế (10 phút)
5. `POST /api/bookings` – tạo đơn (8 phút để thanh toán)
6. `POST /api/payments` `{ bookingCode }` → `paymentUrl` → chuyển khách sang trang thanh toán
7. Cổng thanh toán gọi `GET /api/payments/callback` → ghế chuyển SOLD, đơn PAID
8. `GET /api/bookings/me`, `POST /api/bookings/lookup`, `POST /api/bookings/:code/cancel`

Khi `PAYMENT_PROVIDER=mock`, frontend không mở `paymentUrl` mà mở trang `/thanh-toan`. Trang này gọi `GET /api/payments/mock/pay?txnRef=...&amount=...&result=success` (hoặc `fail`) kèm token của chủ đơn. Mở thẳng `paymentUrl` trên trình duyệt sẽ báo chưa đăng nhập (401).

**Quy tắc tiền và mã giảm giá**

- Đơn đang có giao dịch chờ thì `POST /api/payments` trả lại đúng link đó, không tạo giao dịch mới. Mỗi đơn có tối đa 1 giao dịch `SUCCESS` (có chỉ mục duy nhất trong database).
- Tiền về mà không dùng được cho đơn (trả trùng, đơn đã hủy) → giao dịch `REFUND_DUE`. Admin xem ở `GET /api/payments/refund-due`, **tự chuyển tiền trả khách** rồi xác nhận bằng `POST /api/payments/:id/refunded`.
- Lượt dùng mã giảm giá được giữ ngay khi tạo đơn, trả lại 1 lần khi đơn bị hủy (kể cả đã thanh toán), hết hạn hoặc không giao được vé.

## Kiểm thử

```bash
npm test           # unit test, không cần database
npm run test:int   # kiểm thử tích hợp, cần PostgreSQL và Redis đang chạy
```

`test:int` tự tạo và chỉ chạy trên database có tên kết thúc bằng `_test` (mặc định `datve_test`) và Redis số 9, không đụng dữ liệu đang dùng. Đổi bằng biến `TEST_DATABASE_URL`, `TEST_REDIS_URL`. Không gọi Google, Facebook, SMTP hay AI thật.

Kiểm thử đồng thời (server chạy với `DISABLE_THROTTLE=true`, đã seed):

```bash
npm run test:concurrency
```

## Việc còn để ngỏ (TODO)

- Chạy thử VNPay với tài khoản sandbox thật (gồm cả việc mở lại link thanh toán đã tạo).
- Chạy thử lệnh hoàn tiền VNPay với tài khoản sandbox thật. Hoàn tiền tự động đã làm (commit `e8de8eb`): hủy vé, hủy chuyến, đổi vé rẻ hơn, trả thừa đều tự tạo yêu cầu hoàn và gửi cổng, lỗi thì tự thử lại; tiền mặt/chuyển khoản do nhân viên trả tay rồi xác nhận. Phần gọi API hoàn tiền VNPay viết theo tài liệu, mới kiểm bằng phản hồi giả.
- Lỗ hổng `npm audit` còn lại ở backend: `@nestjs/core` (mức trung bình, chỉ ảnh hưởng endpoint `@Sse` mà web không dùng; cần lên NestJS 11). Chuỗi `exceljs` (`unzipper`, `glob`) đã ép lên bản vá bằng `overrides`. Chi tiết trong `DEPLOY.md` mục 9.
- **Nhà xe hiện không đón/trả khách giữa đường: KHÔNG tạo điểm dừng loại `BOTH`.** Bán theo chặng đã có nhưng còn 3 chỗ chưa sửa, chỉ ảnh hưởng tuyến có điểm `BOTH`: vé/PDF/email và email nhắc lịch ghi giờ đầu tuyến thay vì giờ đón của khách; giữ ghế (Redis) không phân biệt chặng nên hai chặng không chồng nhau vẫn chặn nhau lúc đang giữ; hạn hủy/đổi tính theo giờ xuất bến đầu tuyến. Phải sửa 3 chỗ này trước khi bật đón/trả giữa đường.
