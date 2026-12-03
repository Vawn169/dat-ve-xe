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
    expect(s.byDay).toEqual([{ day: ymd(day), revenue: 300_000, bookings: 3, tickets: 3 }]);
    expect(s).toMatchObject({ revenue: 300_000, bookings: 3, tickets: 3, trips: 3 });
    await newTrip();
  });

  it('tổng theo ngày, tuyến, nhà xe, phương thức, kênh bán đều bằng doanh thu (đã trừ giảm giá); có so sánh kỳ trước, đơn hủy', async () => {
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
    expect(s).toMatchObject({ revenue: 180_000, discount: 20_000, bookings: 2, tickets: 2, cancelled: 1, refunded: 90_000, cancelRate: 33.3, occupancy: 2.5 });
    for (const k of ['byDay', 'byRoute', 'byOperator', 'byProvider', 'byChannel']) expect([k, sum(s[k])]).toEqual([k, 180_000]);
    expect(s.byProvider.map((x: any) => [x.name, x.revenue])).toEqual([['cash', 100_000], ['mock', 80_000]]);
    expect(s.byChannel.map((x: any) => x.name)).toEqual(['COUNTER', 'ONLINE']);
    expect(s.previous).toMatchObject({ revenue: 100_000, trips: 1, bookings: 1, from: ymd(at(-1)), to: ymd(at(-1)) });

    const r = await fetch(`${process.env.TEST_BASE}/admin/stats/export${path}`, { headers: { Authorization: `Bearer ${admin.token}` } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await r.arrayBuffer()) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(['Theo ngày', 'Theo nhà xe', 'Theo phương thức', 'Theo kênh bán']));
    expect(wb.getWorksheet('Theo ngày')!.getRow(2).getCell(1).value).toBe(ymd(day));
    expect(wb.getWorksheet('Theo phương thức')!.getRow(2).getCell(1).value).toBe('Tiền mặt');
    await newTrip();
  });

  it('kỳ chưa kết thúc thì không so sánh với kỳ trước', async () => {
    const admin = await newUser('ADMIN');
    const next = ymd(new Date(Date.now() + 2 * 864e5));
    expect((await call('GET', `/admin/stats?from=${ymd(new Date(Date.now() - 864e5))}&to=${next}`, undefined, admin.token)).data.previous).toBeNull();
  });
});

describe('Tổng quan', () => {
  it('doanh thu hôm nay theo ngày thanh toán, bỏ đơn đã hủy và khoản trả trùng; việc cần xử lý tăng đúng', async () => {
    const admin = await newUser('ADMIN');
    const u = await newUser();
    const get = async () => (await call('GET', '/admin/overview', undefined, admin.token)).data;
    const a = await get();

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

    const z = await get();
    expect(z.sales.today.revenue - a.sales.today.revenue).toBe(100_000);
    expect(z.sales.today.tickets - a.sales.today.tickets).toBe(1);
    expect(z.sales.month.revenue - a.sales.month.revenue).toBe(100_000);
    expect(z.todo.refundDue - a.todo.refundDue).toBe(1);
    expect(z.todo.refundDueAmount - a.todo.refundDueAmount).toBe(100_000);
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
