# Triển khai chạy thật (nhà xe gia đình)

Mô hình: **một máy chủ Linux** (VPS Ubuntu 22.04/24.04, 2 GB RAM là đủ) chạy:

- **Nginx**: phục vụ frontend đã build, chuyển `/api` và `/socket.io` về backend, lo HTTPS.
- **Backend NestJS**: chạy bằng PM2 ở `127.0.0.1:3000`.
- **PostgreSQL + Redis**: chạy bằng Docker qua `docker-compose.prod.yml`, chỉ mở ở `127.0.0.1`.

Thanh toán: chuyển khoản VietQR, nhân viên xác nhận, cộng tiền mặt bán tại quầy (`PAYMENT_PROVIDER=none`).

> Không dùng `docker-compose.yml` (bản dev, mật khẩu `datve`, mở cổng ra ngoài) trên máy chủ thật.

## 1. Cài phần mềm

```bash
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx git curl
# Docker: https://docs.docker.com/engine/install/ubuntu/ (cài cả gói docker-compose-plugin)
# Node 22: https://nodejs.org (hoặc nvm), rồi:
sudo npm install -g pm2
```

Tường lửa: chỉ mở 22 (SSH), 80, 443.

```bash
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

> Docker tự thêm luật iptables cho cổng được publish và **bỏ qua ufw**. Vì vậy `docker-compose.prod.yml` chỉ bind `127.0.0.1`. Không sửa thành `"5432:5432"`.

## 2. Database và Redis

```bash
sudo mkdir -p /srv && sudo chown $USER /srv && cd /srv
git clone <repo> dat-ve-xe && cd dat-ve-xe
cp deploy/db.env.example deploy/db.env && chmod 600 deploy/db.env
# Điền POSTGRES_PASSWORD và REDIS_PASSWORD, mỗi cái tạo bằng: openssl rand -hex 24
docker compose -f docker-compose.prod.yml --env-file deploy/db.env up -d
docker compose -f docker-compose.prod.yml --env-file deploy/db.env ps   # cả hai phải "healthy"
```

`deploy/db.env` đã có trong `.gitignore`, không commit file này.

## 3. Biến môi trường backend (`backend/.env`)

```bash
cd backend && cp .env.example .env && chmod 600 .env
npm run secrets          # tạo JWT_SECRET, PAYMENT_SECRET, CHATBOT_TOOL_KEY mới (không in ra màn hình)
```

Sửa các dòng sau. Server **từ chối khởi động** nếu thiếu hoặc sai một số mục, xem `src/config/env.validation.ts`.

| Biến | Giá trị khi chạy thật |
|---|---|
| `NODE_ENV` | `production` (PM2 cũng đặt sẵn) |
| `DATABASE_URL` | `postgresql://datve:<POSTGRES_PASSWORD>@127.0.0.1:5432/datve?schema=public` |
| `REDIS_URL` | `redis://:<REDIS_PASSWORD>@127.0.0.1:6379/0` (dấu `:` trước mật khẩu là bắt buộc) |
| `JWT_SECRET`, `PAYMENT_SECRET`, `CHATBOT_TOOL_KEY` | do `npm run secrets` tạo; **mới, không dùng lại khóa của máy dev** |
| `PAYMENT_PROVIDER` | `none`: không có cổng online, trang thanh toán chỉ hiện chuyển khoản |
| `BANK_BIN`, `BANK_ACCOUNT_NO`, `BANK_ACCOUNT_NAME`, `BANK_NAME` | tài khoản nhận tiền của nhà xe. Bắt buộc khi `PAYMENT_PROVIDER=none` |
| `APP_URL`, `FRONTEND_URL` | `https://datve.ten-mien.vn` (dùng trong link email) |
| `CORS_ORIGIN` | `https://datve.ten-mien.vn` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | máy chủ gửi email thật, ví dụ Gmail App Password hoặc dịch vụ gửi mail. Để trống thì khách **không nhận được** email vé |
| `ALLOW_PUBLIC_MOCK_PAYMENT` | `false` |
| `DISABLE_THROTTLE` | `false` |
| `SEED_PASSWORD` | xóa dòng này; **không chạy `db:seed`** trên máy chủ thật vì seed xóa sạch dữ liệu |

Bật lại VNPay sau này: đặt `PAYMENT_PROVIDER=vnpay` và điền `VNPAY_*`, không phải sửa code.

## 4. Build và chạy

```bash
cd /srv/dat-ve-xe/backend
npm ci && npx prisma migrate deploy && npm run build
cd ../frontend
npm ci && npm run build          # KHÔNG đặt VITE_MOCK_PAYMENT khi build bản thật
cd .. && pm2 start deploy/ecosystem.config.cjs
pm2 save && pm2 startup          # chạy lệnh sudo mà pm2 in ra để tự chạy khi máy khởi động lại
curl -s localhost:3000/api/health   # {"success":true,"data":{"status":"ok",...}}
```

Tạo tài khoản quản trị đầu tiên: đăng ký trên web, rồi đổi quyền trong database.

```bash
docker exec -it $(docker ps -qf label=com.docker.compose.service=postgres) \
  psql -U datve -d datve -c "UPDATE users SET role='ADMIN' WHERE email='email-cua-ban@...'"
```

**Cập nhật phiên bản mới:**

1. Sao lưu: chạy `deploy/sao-luu-db.sh`.
2. Lấy code mới: `git pull`.
3. Build lại như trên: `npm ci`, `prisma migrate deploy`, build backend và frontend.
4. Khởi động lại backend: `pm2 restart datve-api`.

## 5. HTTPS qua Nginx

```bash
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/datve
sudo nano /etc/nginx/sites-available/datve     # đổi server_name và root (/srv/dat-ve-xe/frontend/dist)
sudo ln -s /etc/nginx/sites-available/datve /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d datve.ten-mien.vn       # tự thêm HTTPS + chuyển http → https, tự gia hạn
```

Tên miền phải trỏ (bản ghi A) về IP máy chủ trước khi chạy certbot.

## 6. Sao lưu database hằng ngày

`deploy/sao-luu-db.sh`:

- Chạy `pg_dump` (định dạng nén `-Fc`) vào `/var/backups/datve/datve-YYYYMMDD-HHMMSS.dump`.
- Giữ 14 ngày; đổi bằng `KEEP_DAYS`.

```bash
sudo mkdir -p /var/backups/datve && sudo chown $USER /var/backups/datve
crontab -e
# 2 giờ sáng mỗi ngày:
0 2 * * * /srv/dat-ve-xe/deploy/sao-luu-db.sh >> /var/log/datve-backup.log 2>&1
```

**Phải có bản sao ở ngoài máy chủ.** Máy chủ hỏng thì mất luôn bản sao lưu nằm trên nó. Thêm một dòng cron chép thư mục `/var/backups/datve` sang Google Drive bằng `rclone`, hoặc tải về máy ở nhà hằng tuần.

**Thử khôi phục.** Làm ngay sau lần sao lưu đầu tiên, rồi mỗi tháng một lần:

```bash
deploy/thu-khoi-phuc.sh            # bản mới nhất; hoặc truyền đường dẫn file .dump
```

Script khôi phục vào database tạm `datve_thu_khoi_phuc`, in số dòng các bảng chính và đơn mới nhất, rồi xóa database tạm. Database đang chạy không bị đụng. Kết quả phải in `KHÔI PHỤC THỬ ĐẠT`, và số đơn phải gần với số trên trang quản trị.

**Khôi phục thật** khi mất dữ liệu:

```bash
pm2 stop datve-api
C=$(docker ps -qf label=com.docker.compose.service=postgres)
docker exec $C psql -U datve -d postgres -c "DROP DATABASE datve" -c "CREATE DATABASE datve"
docker exec -i $C pg_restore -U datve -d datve --no-owner < /var/backups/datve/datve-....dump
pm2 start datve-api
```

## 7. Báo khi server chết

`deploy/kiem-tra-song.sh` gọi `/api/health`. Endpoint này kiểm cả server, PostgreSQL và Redis. Script chỉ báo một lần khi server chết và một lần khi sống lại.

- Muốn nhận tin qua Telegram thì đặt `TELEGRAM_BOT_TOKEN` và `TELEGRAM_CHAT_ID`. Tạo bot bằng @BotFather.

```bash
crontab -e
*/5 * * * * HEALTH_URL=https://datve.ten-mien.vn/api/health TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=... /srv/dat-ve-xe/deploy/kiem-tra-song.sh >> /var/log/datve-health.log 2>&1
```

Script chạy trên chính máy chủ thì không báo được khi **cả máy chủ** tắt. Vì vậy nên thêm một dịch vụ theo dõi miễn phí bên ngoài (UptimeRobot, Better Stack…) ping cùng URL mỗi 5 phút.

## 8. Xoay vòng log

- **Backend (PM2):**

  ```bash
  pm2 install pm2-logrotate
  pm2 set pm2-logrotate:max_size 10M && pm2 set pm2-logrotate:retain 14 && pm2 set pm2-logrotate:compress true
  ```

- **Docker:** `docker-compose.prod.yml` đã giới hạn mỗi container 5 file × 10 MB.
- **Nginx:** Ubuntu đã có sẵn `/etc/logrotate.d/nginx`.
- **Log của cron:** tạo `/etc/logrotate.d/datve`:

  ```
  /var/log/datve-*.log {
      weekly
      rotate 8
      compress
      missingok
      notifempty
  }
  ```

## 9. Lỗ hổng thư viện còn lại (kiểm ngày 11/12/2026)

Kiểm bằng `npm audit --omit=dev` trong `backend/`.

- **exceljs** (2 mức high, ở `unzipper` và `glob`): exceljs 4.4.0 là bản mới nhất nhưng vẫn kéo theo bản lỗi. Đã ép sang bản đã vá bằng `overrides` trong `backend/package.json`: `unzipper` 0.12.5, `archiver-utils` 3, `glob` 15. Test xuất Excel vẫn đạt.
- **@nestjs/core ≤ 11.1.17** (moderate, GHSA-36xv-jgw5-4q75): còn 6 cảnh báo trong nhóm `@nestjs/*`.
  - Lỗi nằm ở endpoint SSE (`@Sse`). Web không dùng `@Sse` nào nên không bị ảnh hưởng.
  - Chỉ NestJS 11.1.18 trở lên mới có bản vá. Nâng NestJS 10 → 11 là thay đổi lớn, để đợt sau.
  - Nếu sau này thêm `@Sse` thì phải nâng NestJS trước.
