// Mục 11: Tổng quan, Thống kê, Lời/lỗ cùng một cách tính doanh thu, cùng theo ngày xe chạy.
// Doanh thu = tiền thực nhận − tiền đã hoàn xong. Khoản hoàn chưa trả hiện riêng là "còn nợ khách".
import { book, call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const vnToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

async function pages(token: string) {
  const d = vnToday();
  const [o, s, f] = await Promise.all([
    call('GET', '/admin/overview', undefined, token),
    call('GET', `/admin/stats?from=${d}&to=${d}`, undefined, token),
    call('GET', `/admin/finance/profit?from=${d}&to=${d}`, undefined, token),
  ]);
  return { o: o.data, s: s.data, f: f.data };
}

describe('Doanh thu thống nhất giữa 3 trang', () => {
  it('vé giữ, vé quầy, vé hủy có phí: 3 trang cùng số; hoàn xong thì doanh thu giảm, hết nợ khách', async () => {
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const before = await pages(admin.token);

    const t = await newTrip();
    const u = await newUser();
    const a = (await book(u.token)).data;
    await pay(await link(a.code, u.token), u.token);
    const c = (await book(u.token)).data;
    await pay(await link(c.code, u.token), u.token);
    expect((await call('POST', `/bookings/${c.code}/cancel`, {}, u.token)).data.refundAmount).toBe(90_000); // giữ phí 10.000
    const seat = await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, status: 'AVAILABLE' } });
    await call('POST', `/trips/${t.id}/holds`, { seatIds: [seat.seatId] }, staff.token);
    const counter = await call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seat.seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token);
    expect(counter.status).toBe(201);
    // Chuyến chạy hôm nay
    await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(), arriveAt: new Date(Date.now() + 72e5) } });

    const mid = await pages(admin.token);
    // Cùng một ngày: 3 trang cùng một con số
    expect(mid.s.revenue).toBe(mid.o.sales.today.revenue);
    expect(mid.f.totals.revenue).toBe(mid.s.revenue);
    expect(mid.s.owed).toBe(mid.f.totals.owed);
    // Chuyến này: nhận 300.000, chưa hoàn xong đồng nào, còn nợ khách 90.000
    const tripF = mid.f.trips.find((x: { tripId: number }) => x.tripId === t.id);
    expect([tripF.revenue, tripF.owed]).toEqual([300_000, 90_000]);
    const tripS = mid.s.tripRows.find((x: { id: number }) => x.id === t.id);
    expect([tripS.revenue, tripS.owed]).toEqual([300_000, 90_000]);
    expect(mid.o.sales.today.revenue - before.o.sales.today.revenue).toBe(300_000);
    // Đếm két hôm nay: tiền thực nhận trong ngày, không phụ thuộc ngày xe chạy
    expect(mid.o.cashToday.received - before.o.cashToday.received).toBe(300_000);
    // Tổng các dòng bằng doanh thu
    const sum = (rows: { revenue: number }[]) => rows.reduce((x, r) => x + r.revenue, 0);
    for (const k of ['byDay', 'byRoute', 'byOperator', 'byProvider', 'byChannel']) expect(sum(mid.s[k])).toBe(mid.s.revenue);

    // Hoàn xong 90.000 cho khách
    await db.refund.updateMany({ where: { booking: { code: c.code } }, data: { status: 'SUCCESS', processedAt: new Date() } });
    const end = await pages(admin.token);
    expect(end.s.revenue).toBe(end.o.sales.today.revenue);
    expect(end.f.totals.revenue).toBe(end.s.revenue);
    const tripF2 = end.f.trips.find((x: { tripId: number }) => x.tripId === t.id);
    expect([tripF2.revenue, tripF2.owed]).toEqual([210_000, 0]);
    expect(end.o.sales.today.revenue - mid.o.sales.today.revenue).toBe(-90_000);
    expect(end.o.cashToday.refunded - mid.o.cashToday.refunded).toBe(90_000);
  });
});
