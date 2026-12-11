// Chạy thật cho nhà xe: không dùng cổng online (PAYMENT_PROVIDER=none), chỉ chuyển khoản VietQR + tiền mặt tại quầy.
// env.js đặt lại biến môi trường cho từng file kiểm thử nên đổi ở đây không ảnh hưởng file khác.
process.env.PAYMENT_PROVIDER = 'none';

import { book, call, db, newUser, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

describe('PAYMENT_PROVIDER=none: tắt cổng online', () => {
  it('giao diện chỉ thấy chuyển khoản, không thấy cổng', async () => {
    const r = await call('GET', '/payments/methods');
    expect(r.data).toEqual({ gateway: 'none', bank: { bankName: 'Ngan hang thu' } });
  });

  it('gọi thanh toán qua cổng: 404, không tạo giao dịch', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const r = await call('POST', '/payments', { bookingCode: b.code }, u.token);
    expect(r.status).toBe(404);
    expect(await db.payment.count({ where: { booking: { code: b.code } } })).toBe(0);
  });

  it('chuyển khoản VietQR vẫn dùng được', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const r = await call('POST', '/payments', { bookingCode: b.code, method: 'bank' }, u.token);
    expect(r.status).toBeLessThan(300);
    expect(r.data).toMatchObject({ method: 'bank', amount: 100_000 });
    expect(r.data.qr).toMatch(/^data:image\/png;base64,/);
  });
});
