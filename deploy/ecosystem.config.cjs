// PM2: giữ backend luôn chạy, tự khởi động lại khi lỗi và khi máy chủ khởi động lại.
// Dùng: pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup
module.exports = {
  apps: [
    {
      name: 'datve-api',
      cwd: __dirname + '/../backend',
      script: 'dist/main.js',
      // Biến môi trường đọc từ backend/.env (ConfigModule); chỉ ép NODE_ENV ở đây
      env: { NODE_ENV: 'production' },
      instances: 1, // 1 tiến trình: giữ ghế, WebSocket và hàng đợi hoàn tiền đang chạy trong một tiến trình
      max_memory_restart: '600M',
      time: true,
    },
  ],
};
