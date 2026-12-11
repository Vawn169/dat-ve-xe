import ExcelJS from 'exceljs';
import { book, call, db, link, newCoupon, newTrip, newUser, pay, secondPayment, start, stop, uid } from './helpers';

beforeAll(start);
afterAll(stop);

const sum = (rows: { revenue: number }[]) => rows.reduce((n, r) => n + r.revenue, 0);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Một ngày trong quá khứ chưa có chuyến nào (ngày trước đó cũng trống) */
async function freeDay() {
  for (;;) {
    const d = new Date(Date.UTC(2000 + Math.floor(Math.random() * 20), 5, 1) + Math.floor(Math.random() * 200) * 864e5);
    if (!(await db.trip.count({ where: { departAt: { gte: new Date(d.getTime() - 3 * 864e5), lt: new Date(d.getTime() + 3 * 864e5) } } }))) return d;
  }
}

describe('Thống kê', () => {
  it('chuyến 00:30, 08:00 và 23:30 giờ Việt Nam đều tính đúng ngày khởi hành', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    const day = await freeDay();
    for (const hour of [0.5, 8, 23.5]) {
      const t = await newTrip();
      await pay(await link((await book(u.token)).data.code, u.token), u.token);
      await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(day.getTime() + (hour - 7) * 36e5) } });
    }
    const s = (await call('GET', `/admin/stats?from=${ymd(day)}&to=${ymd(day)}`, undefined, admin.token)).data;
    expect(s.byDay).toEqual([{ day: ymd(day), revenue: 300_000, owed: 0, bookings: 3, tickets: 3 }]);
    expect(s).toMatchObject({ revenue: 300_000, bookings: 3, tickets: 3, trips: 3 });
    await newTrip();
  });

  it('tổng theo ngày, tuyến, nhà xe, phương thức, kênh bán đều bằng doanh thu (tiền nhận − đã hoàn xong, gồm phí hủy); có so sánh kỳ trước, đơn hủy', async () => {
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const u = await newUser();
    const day = await freeDay();
    const at = (n: number) => new Date(day.getTime() + n * 864e5 + 36e5);

    const prev = await newTrip();
    await pay(await link((await book(u.token)).data.code, u.token), u.token);
    const cur = await newTrip();
    const c = await newCoupon({ amount: 20_000 });
    await pay(await link((await book(u.token, { couponCode: c.code })).data.code, u.token), u.token);
    const cancelled = (await book(u.token)).data;
    await pay(await link(cancelled.code, u.token), u.token);
    await call('POST', `/bookings/${cancelled.code}/cancel`, {}, u.token);
    await call('POST', `/bookings/${(await book(u.token)).data.code}/cancel`, {}, u.token); // chưa trả tiền: không tính vào tỉ lệ hủy
    const seatId = (await db.tripSeat.findFirstOrThrow({ where: { tripId: cur.id, status: 'AVAILABLE' }, orderBy: { seatId: 'asc' } })).seatId;
    await call('POST', `/trips/${cur.id}/holds`, { seatIds: [seatId] }, staff.token);
    const counter = await call('POST', '/staff/bookings', { tripId: cur.id, seatIds: [seatId], pickupStopId: cur.pickup, dropoffStopId: cur.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token);
    expect(counter.data.status).toBe('PAID');
    await db.trip.update({ where: { id: prev.id }, data: { departAt: at(-1) } });
    await db.trip.update({ where: { id: cur.id }, data: { departAt: at(0) } });

    const path = `?from=${ymd(day)}&to=${ymd(day)}`;
    const s = (await call('GET', `/admin/stats${path}`, undefined, admin.token)).data;
    // Nhận: 80.000 (mã giảm 20.000) + 100.000 (vé đã hủy, khoản hoàn 90.000 chưa trả xong) + 100.000 tiền mặt
    expect(s).toMatchObject({ revenue: 280_000, refunded: 0, owed: 90_000, discount: 20_000, bookings: 2, tickets: 2, cancelled: 1, cancelRate: 33.3, occupancy: 2.5 });
    for (const k of ['byDay', 'byRoute', 'byOperator', 'byProvider', 'byChannel']) expect([k, sum(s[k])]).toEqual([k, 280_000]);
    expect(s.byProvider.map((x: any) => [x.name, x.revenue])).toEqual([['mock', 180_000], ['cash', 100_000]]);
    expect(s.byChannel.map((x: any) => x.name)).toEqual(['WEB', 'COUNTER']);
    // Hoàn xong 90.000 thì doanh thu còn 190.000 (nhà xe giữ phí hủy 10.000)
    await db.refund.updateMany({ where: { booking: { code: cancelled.code } }, data: { status: 'SUCCESS', processedAt: new Date() } });
    expect((await call('GET', `/admin/stats${path}`, undefined, admin.token)).data).toMatchObject({ revenue: 190_000, refunded: 90_000, owed: 0 });
    expect(s.previous).toMatchObject({ revenue: 100_000, trips: 1, bookings: 1, from: ymd(at(-1)), to: ymd(at(-1)) });

    const r = await fetch(`${process.env.TEST_BASE}/admin/stats/export${path}`, { headers: { Authorization: `Bearer ${admin.token}` } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await r.arrayBuffer()) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(['Theo ngày', 'Theo nhà xe', 'Theo phương thức', 'Theo kênh bán']));
    expect(wb.getWorksheet('Theo ngày')!.getRow(2).getCell(1).value).toBe(ymd(day));
    expect(wb.getWorksheet('Theo phương thức')!.getRow(2).getCell(1).value).toBe('Tiền mặt'); // sau khi hoàn: tiền mặt 100.000 > cổng 90.000
    await newTrip();
  });

  it('kỳ chưa kết thúc thì không so sánh với kỳ trước', async () => {
    const admin = await newUser('ADMIN');
    const next = ymd(new Date(Date.now() + 2 * 864e5));
    expect((await call('GET', `/admin/stats?from=${ymd(new Date(Date.now() - 864e5))}&to=${next}`, undefined, admin.token)).data.previous).toBeNull();
  });
});

describe('Tổng quan', () => {
  it('doanh thu hôm nay theo ngày xe chạy (tiền nhận − đã hoàn xong), còn nợ khách, tiền thu trong ngày; việc cần xử lý tăng đúng', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    const get = async () => (await call('GET', '/admin/overview', undefined, admin.token)).data;
    const a = await get();
    const run = await newTrip();

    const b1 = (await book(u.token)).data;
    const p1 = await link(b1.code, u.token);
    const dup = await secondPayment(b1.code);
    await pay(p1, u.token);
    await pay(dup, u.token);
    const b2 = (await book(u.token)).data;
    await pay(await link(b2.code, u.token), u.token);
    await call('POST', `/bookings/${b2.code}/cancel`, {}, u.token);
    await book(u.token); // chờ thanh toán
    await call('POST', '/support', { subject: 'Cần hỗ trợ', message: 'Nội dung cần hỗ trợ' }, u.token);
    const soon = await newTrip();
    await db.trip.update({ where: { id: soon.id }, data: { departAt: new Date(Date.now() + 36e5) } });
    // Chuyến của các đơn trên chạy hôm nay
    await db.trip.update({ where: { id: run.id }, data: { departAt: new Date(), arriveAt: new Date(Date.now() + 72e5) } });

    const z = await get();
    // Nhận 300.000 (vé, khoản trả trùng, vé đã hủy); chưa hoàn xong khoản nào nên còn nợ khách 100.000 + 90.000
    expect(z.sales.today.revenue - a.sales.today.revenue).toBe(300_000);
    expect(z.sales.today.owed - a.sales.today.owed).toBe(190_000);
    expect(z.sales.today.tickets - a.sales.today.tickets).toBe(1);
    expect(z.cashToday.received - a.cashToday.received).toBe(300_000);
    // Khoản trả trùng qua cổng được hoàn tự động nên không nằm trong việc cần người xử lý; đơn hủy cũng vậy
    expect(z.todo.refundDue - a.todo.refundDue).toBe(0);
    expect(await db.refund.count({ where: { booking: { code: { in: [b1.code, b2.code] } }, status: 'PENDING' } })).toBe(2);
    expect(z.todo.pendingPayment - a.todo.pendingPayment).toBe(1);
    expect(z.todo.openSupport - a.todo.openSupport).toBe(1);
    expect(z.upcomingCount - a.upcomingCount).toBe(1);
    expect(z.todo.emptyTrips - a.todo.emptyTrips).toBe(1);
    expect(sum(z.byDay.filter((d: any) => d.day === z.today))).toBe(z.sales.today.revenue);
    expect(z.recent[0]).toMatchObject({ status: 'PENDING_PAYMENT' });
    expect(z.recent[0]).not.toHaveProperty('contactPhone');
    await newTrip();
  });
});

describe('Đơn vé và người dùng', () => {
  it('lọc theo kênh, ngày đặt; số đơn theo trạng thái khớp danh sách', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    const name = `Khách ${uid()}`;
    const b1 = (await book(u.token, { contactName: name })).data;
    const b2 = (await book(u.token, { contactName: name })).data;
    await pay(await link(b1.code, u.token), u.token);
    // 23:30 ngày 05/03/2020 giờ Việt Nam
    await db.booking.update({ where: { code: b2.code }, data: { createdAt: new Date('2020-03-05T16:30:00Z') } });
    const q = `q=${encodeURIComponent(name)}`;
    const list = async (more = '') => (await call('GET', `/bookings?${q}${more}`, undefined, admin.token)).data.map((b: any) => b.code);
    expect((await list()).sort()).toEqual([b1.code, b2.code].sort());
    expect(await list('&from=2020-03-05&to=2020-03-05')).toEqual([b2.code]);
    expect(await list('&from=2020-03-06&to=2020-03-06')).toEqual([]);
    expect(await list('&channel=COUNTER')).toEqual([]);
    expect((await call('GET', `/bookings?${q}&from=2020-02-30`, undefined, admin.token)).status).toBe(400);
    expect((await call('GET', `/bookings?channel=XYZ`, undefined, admin.token)).status).toBe(400);
    const sm = (await call('GET', `/bookings/summary?${q}&status=PAID`, undefined, admin.token)).data;
    expect(sm.sort((x: any, y: any) => x.status.localeCompare(y.status))).toEqual([
      { status: 'PAID', count: 1, amount: 100_000 },
      { status: 'PENDING_PAYMENT', count: 1, amount: 100_000 },
    ]);
  });

  it('lịch sử giao dịch và chi tiết khách không lộ dữ liệu nhạy cảm', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    await pay(p, u.token, 'fail');
    await pay(await link(b.code, u.token), u.token);
    const c = (await book(u.token)).data;
    await call('POST', `/bookings/${c.code}/cancel`, {}, u.token);

    const ps = (await call('GET', `/admin/bookings/${b.code}/payments`, undefined, admin.token)).data;
    expect(ps.map((x: any) => x.status)).toEqual(['FAILED', 'SUCCESS']);
    for (const k of ['rawData', 'paymentUrl']) expect(ps[0]).not.toHaveProperty(k);
    const d = (await call('GET', `/admin/users/${u.id}`, undefined, admin.token)).data;
    expect(d).toMatchObject({ email: u.email, bookings: 2, paid: 1, cancelled: 1, spent: 100_000, openSupport: 0 });
    expect(d.recent.map((x: any) => x.code)).toEqual([c.code, b.code]);
    for (const k of ['passwordHash', 'googleId', 'facebookId', 'tokenVersion']) expect(d).not.toHaveProperty(k);
    expect((await call('GET', '/admin/users/2147483647', undefined, admin.token)).status).toBe(404);
    expect((await call('GET', '/admin/bookings/KHONGCO/payments', undefined, admin.token)).status).toBe(404);
  });

  it('chỉ quản trị viên xem được; nhân viên chỉ xem được số đơn theo trạng thái', async () => {
    const u = await newUser();
    const staff = await newUser('STAFF');
    for (const path of ['/admin/overview', `/admin/users/${u.id}`, '/admin/bookings/ABC/payments', '/admin/stats?from=2026-01-01&to=2026-01-02']) {
      expect([path, (await call('GET', path)).status]).toEqual([path, 401]);
      expect([path, (await call('GET', path, undefined, u.token)).status]).toEqual([path, 403]);
      expect([path, (await call('GET', path, undefined, staff.token)).status]).toEqual([path, 403]);
    }
    expect((await call('GET', '/bookings/summary', undefined, u.token)).status).toBe(403);
    expect((await call('GET', '/bookings/summary', undefined, staff.token)).status).toBe(200);
  });
});

describe('Trang quản trị riêng: việc cần xử lý, tìm kiếm chung', () => {
  it('chuông và số đỏ ở menu: chuyển khoản chờ, hỗ trợ chưa trả lời, chuyến sắp hết chỗ; việc hoàn tiền chỉ quản trị viên thấy', async () => {
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const u = await newUser();
    const tasks = async (token: string) => (await call('GET', '/admin/tasks', undefined, token)).data;
    const overview = async () => (await call('GET', '/admin/overview', undefined, admin.token)).data;
    const a = await tasks(admin.token);
    const o1 = await overview();
    expect(Object.keys(await tasks(staff.token)).sort()).toEqual(['almostFull', 'bankPending', 'openSupport']);
    expect(a).toHaveProperty('needsRefund');
    expect((await call('GET', '/admin/tasks', undefined, u.token)).status).toBe(403);

    await call('POST', '/payments', { bookingCode: (await book(u.token)).data.code, method: 'bank' }, u.token);
    await call('POST', '/support', { subject: 'Cần hỗ trợ', message: 'Nội dung cần hỗ trợ' }, u.token);
    const full = await newTrip(); // còn đúng 2 ghế trống, chạy sau 1 giờ
    await db.trip.update({ where: { id: full.id }, data: { departAt: new Date(Date.now() + 36e5) } });
    const seats = await db.tripSeat.findMany({ where: { tripId: full.id }, orderBy: { seatId: 'asc' } });
    await db.tripSeat.updateMany({ where: { id: { in: seats.slice(2).map((s) => s.id) } }, data: { status: 'SOLD' } });

    const z = await tasks(admin.token);
    expect([z.bankPending - a.bankPending, z.openSupport - a.openSupport, z.almostFull - a.almostFull]).toEqual([1, 1, 1]);
    expect(await tasks(staff.token)).toEqual({ bankPending: z.bankPending, openSupport: z.openSupport, almostFull: z.almostFull });
    const o2 = await overview();
    expect([o2.todo.bankPending - o1.todo.bankPending, o2.todo.almostFull - o1.todo.almostFull]).toEqual([1, 1]);
    expect(typeof o2.runningNow).toBe('number');
    expect(o2.occupancyToday).toBeGreaterThanOrEqual(0);
    expect(o2.occupancyToday).toBeLessThanOrEqual(100);
    await newTrip();
  });

  it('tìm theo mã vé (không phân biệt hoa thường), SĐT; tài khoản chỉ quản trị viên tìm được', async () => {
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const u = await newUser();
    const b = (await book(u.token, { contactPhone: '0987123456' })).data;
    const search = async (q: string, token: string) => (await call('GET', `/admin/search?q=${encodeURIComponent(q)}`, undefined, token)).data;

    const byCode = await search(b.code.slice(0, 6).toLowerCase(), staff.token);
    expect(byCode.bookings.map((x: { code: string }) => x.code)).toContain(b.code);
    expect(byCode.users).toEqual([]);
    expect((await search('0987123456', admin.token)).bookings[0]).toMatchObject({ code: b.code, contactPhone: '0987123456', status: 'PENDING_PAYMENT' });
    expect((await search(u.email, admin.token)).users).toEqual([expect.objectContaining({ id: u.id, email: u.email })]);
    expect((await search(u.email, admin.token)).users[0]).not.toHaveProperty('passwordHash');
    expect(await search('a', admin.token)).toEqual({ bookings: [], users: [] });
    expect((await call('GET', '/admin/search?q=VE', undefined, u.token)).status).toBe(403);
  });
});
