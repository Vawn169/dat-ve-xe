const { execSync } = require('child_process');
const path = require('path');

// Tạo database kiểm thử (nếu chưa có) và chạy migration
module.exports = () => {
  require('./env.js');
  execSync('npx prisma migrate deploy', { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'pipe' });
};
