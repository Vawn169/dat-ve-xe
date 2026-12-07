import { BookingService } from '../src/booking/booking.service';
import { app, book, call, db, link, newTrip, newUser, pay, start, stop, uid } from './helpers';

beforeAll(start);
afterAll(stop);

describe('3.3 Dữ liệu xấu trả 400, không phải 500', () => {
  it.each(['99999999999999', '2147483648', '0', '-1', '1.5', 'abc'])('GET /trips/%s', async (id) => {
    expect((await call('GET', `/trips/${id}`)).status).toBe(400);
  });

  it('chuyến không tồn tại vẫn trả 404', async () => expect((await call('GET', '/trips/2147483647')).status).toBe(404));

  it('ngày không có thật, trạng thái sai và null', async () => {
    const admin = await newUser('ADMIN');
    const get = async (p: string) => (await call('GET', p, undefined, admin.token)).status;
    expect(await get('/admin/stats?from=2026-99-99&to=2026-12-01')).toBe(400);
    expect(await get('/admin/stats?from=2026-11-01&to=2026-02-30')).toBe(400);
    expect(await get('/admin/stats?from=2026-11-01&to=2026-11-30')).toBe(200);
    expect(await get('/trips?from=Ha%20Noi&to=Sa%20Pa&date=2026-02-30')).toBe(400);
    expect(await get('/admin/support?status=XYZ')).toBe(400);
    expect(await get('/admin/support?status=OPEN')).toBe(200);
    expect(await get('/admin/support')).toBe(200);
    for (const body of [{ fullName: null }, { phone: null }]) expect((await call('PATCH', '/auth/me', body, admin.token)).status).toBe(400);
    expect((await call('PATCH', '/auth/me', { fullName: 'Tên Mới' }, admin.token)).data.fullName).toBe('Tên Mới');
    const u = await newUser();
    for (const body of [{ role: null }, { isLocked: null }]) expect((await call('PATCH', `/admin/users/${u.id}`, body, admin.token)).status).toBe(400);
  });

  it('mã số quá lớn trong nội dung gửi lên', async () => {
    const u = await newUser();
    const big = 99999999999;
    const t = await newTrip();
    expect((await call('POST', `/trips/${t.id}/holds`, { seatIds: [big] }, u.token)).status).toBe(400);
    const body = { tripId: big, seatIds: [1], pickupStopId: 1, dropoffStopId: 1, contactName: 'Khách', contactPhone: '0911000001', contactEmail: 'a@example.com' };
    expect((await call('POST', '/bookings', body, u.token)).status).toBe(400);
  });

  it('ngày sai ở danh sách chuyến cho nhân viên, nội dung gửi lên là mảng', async () => {
    const staff = await newUser('STAFF');
    for (const d of ['2026-99-99', 'XYZ', '-1']) expect((await call('GET', `/trips/manage/list?date=${d}`, undefined, staff.token)).status).toBe(400);
    expect((await call('GET', '/trips/manage/list?date=2026-12-09', undefined, staff.token)).status).toBe(200);
    expect((await call('GET', '/trips/manage/list', undefined, staff.token)).status).toBe(200);
    expect((await call('PATCH', '/auth/me', [], staff.token)).status).toBe(400);
    expect((await call('POST', '/support', [{ subject: 'x' }], staff.token)).status).toBe(400);
    const admin = await newUser('ADMIN');
    expect((await call('DELETE', '/admin/kb/2147483647', undefined, admin.token)).status).toBe(404);
  });
});

it('3.5 có header bảo mật, không lộ X-Powered-By', async () => {
  const { headers } = await call('GET', '/health');
  expect(headers.get('x-powered-by')).toBeNull();
  expect(headers.get('x-content-type-options')).toBe('nosniff');
  expect(headers.get('x-frame-options')).toBe('SAMEORIGIN');
  expect(headers.get('strict-transport-security')).toBeTruthy();
  expect(headers.get('content-security-policy')).toContain("default-src 'self'");
});

describe('3.7 Không chèn được HTML vào email', () => {
  const EVIL = '<a href="https://evil.test">Bấm</a>';
  const lastMail = (to: string) => db.mailLog.findFirstOrThrow({ where: { to }, orderBy: { id: 'desc' } });
  const expectSafe = (html: string) => {
    expect(html).not.toContain('<a href="https://evil.test"');
    expect(html).toContain('&lt;a href=&quot;https://evil.test&quot;&gt;');
  };

  it('email vé (tên liên hệ và tên hành khách), nhắc lịch, hủy chuyến', async () => {
    const admin = await newUser('ADMIN');
    const t = await newTrip();
    const u = await newUser();
    const to = `${uid()}@example.com`;
    const b = (await book(u.token, { contactName: EVIL, contactEmail: to, passengers: [{ name: EVIL }] })).data;
    await pay(await link(b.code, u.token), u.token);
    const ticket = (await lastMail(to)).html;
    expectSafe(ticket);
    expect(ticket.match(/&lt;a href/g)!.length).toBe(2);

    await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(Date.now() + 36e5) } });
    await app.get(BookingService, { strict: false }).sendReminders();
    const reminder = await lastMail(to);
    expect(reminder.subject).toContain('Nhắc lịch');
    expectSafe(reminder.html);

    await call('POST', `/trips/${t.id}/cancel`, {}, admin.token);
    const cancelled = await lastMail(to);
    expect(cancelled.subject).toContain('bị hủy');
    expectSafe(cancelled.html);
  });

  it('email hủy vé (tên điểm đi/đến) và trả lời hỗ trợ', async () => {
    const t = await newTrip();
    const { routeId } = await db.trip.findUniqueOrThrow({ where: { id: t.id } });
    await db.route.update({ where: { id: routeId }, data: { originCity: EVIL } });
    const u = await newUser();
    const to = `${uid()}@example.com`;
    const b = (await book(u.token, { contactEmail: to })).data;
    await pay(await link(b.code, u.token), u.token);
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    const cancel = await lastMail(to);
    expect(cancel.html).toContain('đã được hủy');
    expectSafe(cancel.html);

    const staff = await newUser('STAFF');
    const r = await call('POST', '/support', { subject: 'Cần hỗ trợ', message: EVIL }, u.token);
    expect((await call('POST', `/admin/support/${r.data.id}/reply`, { reply: EVIL }, staff.token)).status).toBeLessThan(300);
    const html = (await lastMail(u.email)).html;
    expectSafe(html);
    expect(html.match(/&lt;a href/g)!.length).toBe(2);
  });

  it('email đặt lại mật khẩu và mã đăng nhập', async () => {
    const u = await newUser('CUSTOMER', { fullName: EVIL });
    for (const path of ['/auth/forgot-password', '/auth/login-code']) {
      await call('POST', path, { email: u.email });
      expectSafe((await lastMail(u.email)).html);
    }
  });
});
