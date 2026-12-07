import * as jwt from 'jsonwebtoken';
import { RefundService } from '../src/payment/refund.service';
import { app, book, call, db, link, newTrip, newUser, pay, PASSWORD, start, stop, uid } from './helpers';

const realFetch = global.fetch;
let google: Record<string, unknown> = {};
let facebook: { id: string; email: string } = { id: '', email: '' };

beforeAll(async () => {
  // Giả lập máy chủ Google / Facebook, các lời gọi khác đi thẳng tới server đang kiểm thử
  global.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.startsWith('https://oauth2.googleapis.com/')) return reply(google);
    if (url.startsWith('https://graph.facebook.com/debug_token')) return reply({ data: { is_valid: true, app_id: 'test-fb-app', user_id: facebook.id } });
    if (url.startsWith('https://graph.facebook.com/me')) return reply({ ...facebook, name: 'Người FB' });
    if (url.startsWith('https://')) throw new Error(`Kiểm thử không được gọi ra ngoài: ${url}`);
    return realFetch(input, init);
  }) as typeof fetch;
  await start();
});
afterAll(async () => {
  await stop();
  global.fetch = realFetch;
});

const loginGoogle = (email: string, extra: Record<string, unknown> = {}) => {
  google = { aud: 'test-google-client', iss: 'https://accounts.google.com', sub: `g-${email}`, email, email_verified: 'true', name: 'Chủ Thật', exp: String(Math.floor(Date.now() / 1000) + 600), ...extra };
  return call('POST', '/auth/google', { credential: 'x'.repeat(40) });
};
const loginFacebook = (email: string) => {
  facebook = { id: `f-${email}`, email };
  return call('POST', '/auth/facebook', { accessToken: 'x'.repeat(40) });
};
const me = (token: string) => call('GET', '/auth/me', undefined, token);
const loginPw = (email: string, password = PASSWORD) => call('POST', '/auth/login', { email, password });
const attacker = async (email: string) =>
  (await call('POST', '/auth/register', { fullName: 'Kẻ Xấu', email, phone: '0911000009', password: PASSWORD })).data.accessToken as string;
async function codeFor(email: string) {
  await call('POST', '/auth/login-code', { email });
  const m = await db.mailLog.findFirstOrThrow({ where: { to: email }, orderBy: { id: 'desc' } });
  return m.subject.match(/\d{6}/)![0];
}

describe('Bổ sung 4: khóa và đổi quyền có tác dụng ngay', () => {
  it('hạ quyền nhân viên: token cũ không vào được API nhân viên, vẫn dùng được như khách', async () => {
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    expect((await call('GET', '/admin/support', undefined, staff.token)).status).toBe(200);
    await call('PATCH', `/admin/users/${staff.id}`, { role: 'CUSTOMER' }, admin.token);
    expect((await call('GET', '/admin/support', undefined, staff.token)).status).toBe(403);
    expect((await me(staff.token)).data.role).toBe('CUSTOMER');
  });

  it('khóa tài khoản: token cũ bị từ chối ngay, mở khóa lại cũng phải đăng nhập lại', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    await call('PATCH', `/admin/users/${u.id}`, { isLocked: true }, admin.token);
    expect((await me(u.token)).status).toBe(401);
    await call('PATCH', `/admin/users/${u.id}`, { isLocked: false }, admin.token);
    expect((await me(u.token)).status).toBe(401);
    expect((await me((await loginPw(u.email)).data.accessToken)).status).toBe(200);
  });

  it('trang công khai vẫn mở được khi gửi kèm token đã bị khóa', async () => {
    const u = await newUser();
    await db.user.update({ where: { id: u.id }, data: { isLocked: true } });
    expect((await call('GET', '/auth/providers', undefined, u.token)).status).toBe(200);
  });

  it('đổi mật khẩu: token cũ hết hiệu lực, token mới trả về dùng được', async () => {
    const u = await newUser();
    const r = await call('POST', '/auth/change-password', { currentPassword: PASSWORD, newPassword: 'MatkhauMoi@1' }, u.token);
    expect((await me(u.token)).status).toBe(401);
    expect((await me(r.data.accessToken)).status).toBe(200);
  });
});

describe('Bổ sung 6: không chiếm được tài khoản qua Google / Facebook', () => {
  it('kẻ xấu đăng ký trước bằng email nạn nhân: chủ thật vào bằng Google thì mật khẩu và token của kẻ xấu mất tác dụng', async () => {
    const email = `${uid()}@gmail.com`;
    const bad = await attacker(email);
    const r = await loginGoogle(email);
    expect(r.status).toBe(200);
    expect((await me(r.data.accessToken)).status).toBe(200);
    expect((await me(bad)).status).toBe(401);
    expect((await loginPw(email)).status).toBe(401);
    expect(r.data.passwordCleared).toBe(true);
  });

  it('tương tự khi chủ thật vào bằng mã qua email', async () => {
    const email = `${uid()}@example.com`;
    const bad = await attacker(email);
    const r = await call('POST', '/auth/login-code/verify', { email, code: await codeFor(email) });
    expect((await me(bad)).status).toBe(401);
    expect((await loginPw(email)).status).toBe(401);
    expect(r.data.passwordCleared).toBe(true);
  });

  it('kẻ xấu tạo trước bằng Facebook: chủ thật đặt lại mật khẩu thì liên kết Facebook và token đó bị gỡ', async () => {
    const email = `${uid()}@example.com`;
    const bad = (await loginFacebook(email)).data.accessToken;
    expect((await me(bad)).status).toBe(200);
    await call('POST', '/auth/forgot-password', { email });
    const mail = await db.mailLog.findFirstOrThrow({ where: { to: email }, orderBy: { id: 'desc' } });
    const token = mail.html.match(/token=([a-f0-9]+)/)![1];
    const both = await Promise.all([1, 2].map(() => call('POST', '/auth/reset-password', { token, password: 'MatkhauMoi@1' })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 400]); // đường dẫn chỉ dùng được 1 lần
    expect((await me(bad)).status).toBe(401);
    expect((await loginFacebook(email)).status).toBe(409);
    expect((await loginPw(email, 'MatkhauMoi@1')).status).toBe(200);
  });

  it('tài khoản đã xác minh: vào bằng Google chỉ thêm liên kết, giữ nguyên mật khẩu và phiên', async () => {
    const u = await newUser('CUSTOMER', { email: `${uid()}@gmail.com`, emailVerifiedAt: new Date() });
    const r = await loginGoogle(u.email);
    expect(r.status).toBe(200);
    expect(r.data.passwordCleared).toBeUndefined();
    expect((await me(u.token)).status).toBe(200);
    expect((await loginPw(u.email)).status).toBe(200);
    expect((await loginGoogle(u.email)).status).toBe(200);
  });

  it('Facebook không được gắn vào tài khoản có sẵn chỉ vì trùng email', async () => {
    const u = await newUser('ADMIN', { emailVerifiedAt: new Date() });
    expect((await loginFacebook(u.email)).status).toBe(409);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).facebookId).toBeNull();
  });

  it('Google với email hãng khác (không phải Gmail/Workspace) cũng không vào được tài khoản có sẵn', async () => {
    const u = await newUser('CUSTOMER', { emailVerifiedAt: new Date() });
    expect((await loginGoogle(u.email)).status).toBe(409);
    expect((await loginGoogle(u.email, { hd: 'example.com' })).status).toBe(200);
  });

  it('tài khoản Google khác không thay được liên kết đã có; token sai ứng dụng hoặc nơi phát hành bị từ chối', async () => {
    const email = `${uid()}@gmail.com`;
    expect((await loginGoogle(email)).status).toBe(200);
    expect((await loginGoogle(email, { sub: 'google-khac' })).status).toBe(409);
    expect((await loginGoogle(email, { aud: 'ung-dung-khac' })).status).toBe(401);
    expect((await loginGoogle(email, { iss: 'https://evil.test' })).status).toBe(401);
    expect((await loginGoogle(email, { email_verified: 'false' })).status).toBe(401);
  });

  it('tài khoản bị khóa không vào được bằng Google', async () => {
    const email = `${uid()}@gmail.com`;
    await loginGoogle(email);
    await db.user.update({ where: { email }, data: { isLocked: true } });
    expect((await loginGoogle(email)).status).toBe(403);
  });
});

it('mã đăng nhập: gửi 40 mã sai cùng lúc chỉ thử được đúng 5, sau đó mã đúng cũng bị từ chối', async () => {
  const u = await newUser('CUSTOMER', { emailVerifiedAt: new Date() });
  const real = await codeFor(u.email);
  const wrong = Array.from({ length: 41 }, (_, i) => String(100000 + i)).filter((c) => c !== real).slice(0, 40);
  await Promise.all(wrong.map((code) => call('POST', '/auth/login-code/verify', { email: u.email, code })));
  expect((await db.loginCode.findFirstOrThrow({ where: { userId: u.id } })).attempts).toBe(5);
  expect((await call('POST', '/auth/login-code/verify', { email: u.email, code: real })).status).toBe(401);
});

it('3.4 JWT tự ký bằng khóa mẫu cũ không vào được API quản trị', async () => {
  const admin = await newUser('ADMIN');
  const real = jwt.decode(admin.token) as jwt.JwtPayload;
  const { iat, exp, ...payload } = real;
  const forged = jwt.sign(payload, 'doi-thanh-chuoi-bi-mat', { expiresIn: '1h' });
  expect((await call('GET', '/admin/users', undefined, admin.token)).status).toBe(200);
  expect((await call('GET', '/admin/users', undefined, forged)).status).toBe(401);
});

describe('Xóa tài khoản', () => {
  const del = (token: string, password = PASSWORD) => call('POST', '/auth/me/delete', { password }, token);

  it('sai mật khẩu, nhân viên, còn vé sắp đi: không cho xóa', async () => {
    const u = await newUser();
    expect((await del(u.token, 'SaiMatKhau@1')).code).toBe('WRONG_PASSWORD');
    expect((await del((await newUser('STAFF')).token)).status).toBe(403);
    expect((await call('POST', '/auth/me/delete', {}, u.token)).status).toBe(400);

    await newTrip();
    const b = (await book(u.token)).data;
    const r = await del(u.token);
    expect(r.status).toBe(409); // đơn đang chờ thanh toán
    await pay(await link(b.code, u.token), u.token);
    expect((await del(u.token)).status).toBe(409); // vé chưa đi
    expect((await call('GET', '/auth/me', undefined, u.token)).status).toBe(200);
  });

  it('xóa xong: không đăng nhập lại được, token cũ hết hiệu lực, thông tin cá nhân bị xóa, đơn cũ còn để đối soát', async () => {
    const u = await newUser('CUSTOMER', { fullName: 'Nguyễn Văn Xóa', phone: '0911222333', googleId: `g-${uid()}` });
    await newTrip();
    const b = (await book(u.token, { passengers: [{ name: 'Hành Khách Riêng' }] })).data;
    await pay(await link(b.code, u.token), u.token);
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    await app.get(RefundService, { strict: false }).processDue(); // tiền hoàn xong rồi mới xóa được
    await call('POST', '/auth/me/passengers', { fullName: 'Người Nhà' }, u.token);
    await call('POST', '/support', { subject: 'Hỏi', message: 'Nội dung hỏi', contactPhone: '0911222333' }, u.token);

    const r = await del(u.token);
    expect(r.status).toBe(200);
    expect((await call('GET', '/auth/me', undefined, u.token)).status).toBe(401);
    expect((await call('POST', '/auth/login', { email: u.email, password: PASSWORD })).status).toBe(401);

    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ fullName: 'Tài khoản đã xóa', phone: '', googleId: null, isLocked: true });
    expect(row.email).not.toBe(u.email);
    expect(row.deletedAt).not.toBeNull();
    expect(await db.savedPassenger.count({ where: { userId: u.id } })).toBe(0);
    expect(await db.supportRequest.count({ where: { userId: u.id, contactPhone: { not: null } } })).toBe(0);

    const kept = await db.booking.findUniqueOrThrow({ where: { code: b.code }, include: { items: true } });
    expect(kept).toMatchObject({ status: 'CANCELLED', contactPhone: '', contactEmail: '', totalAmount: 100_000 });
    expect(kept.items.every((i) => i.passengerName === null)).toBe(true);

    // Email cũ đăng ký lại được tài khoản mới
    expect((await call('POST', '/auth/register', { fullName: 'Người Mới', email: u.email, phone: '0911000009', password: PASSWORD })).status).toBeLessThan(300);

    // Quản trị không mở khóa lại tài khoản đã xóa
    const admin = await newUser('ADMIN');
    expect((await call('PATCH', `/admin/users/${u.id}`, { isLocked: false }, admin.token)).status).toBe(409);
  });
});
