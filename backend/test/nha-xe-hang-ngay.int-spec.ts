// Kịch bản một ngày của nhà xe: khách mua online, nhân viên bán tại quầy, soát vé, hủy, đổi chuyến, hủy chuyến.
// Kiểm tra hai kênh bán luôn thấy cùng một trạng thái ghế và danh sách hành khách luôn đúng.
import { call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

type Trip = { id: number; pickup: number; dropoff: number };

async function seatIdsOf(tripId: number) {
  const t = await db.trip.findUniqueOrThrow({ where: { id: tripId }, include: { tripSeats: { include: { seat: true }, orderBy: { seatId: 'asc' } } } });
  return t.tripSeats.map((ts) => ({ id: ts.seatId, code: ts.seat.code }));
}
const seatStatus = async (tripId: number, seatId: number, token?: string) =>
  ((await call('GET', `/trips/${tripId}/seats`, undefined, token)).data.seats as { seatId: number; status: string }[]).find((s) => s.seatId === seatId)?.status;
const hold = (t: Trip, seatId: number, token: string) => call('POST', `/trips/${t.id}/holds`, { seatIds: [seatId] }, token);
const contact = { contactName: 'Khách Thử', contactPhone: '0911000001' };

async function online(t: Trip, seatId: number, u: { token: string }, payNow = true) {
  expect((await hold(t, seatId, u.token)).status).toBeLessThan(300);
  const b = await call('POST', '/bookings', { tripId: t.id, seatIds: [seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, ...contact, contactEmail: 'k@example.com' }, u.token);
  expect(b.status).toBe(201);
  if (payNow) await pay(await link(b.data.code, u.token), u.token);
  return b.data.code as string;
}
async function counter(t: Trip, seatId: number, staff: { token: string }) {
  const h = await hold(t, seatId, staff.token);
  if (h.status >= 300) return h;
  return call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token);
}
const manifest = async (tripId: number, token: string) => (await call('GET', `/staff/trips/${tripId}/passengers`, undefined, token)).data;

describe('Hai kênh bán dùng chung một sơ đồ ghế', () => {
  it('vé online đã trả: quầy thấy SOLD, không giữ/bán được; vé quầy: khách online thấy SOLD; danh sách có cả hai', async () => {
    const t = await newTrip();
    const [s1, s2] = await seatIdsOf(t.id);
    const u = await newUser();
    const staff = await newUser('STAFF');
    const code = await online(t, s1.id, u);

    expect(await seatStatus(t.id, s1.id, staff.token)).toBe('SOLD');
    const again = await counter(t, s1.id, staff);
    expect(again.status).toBe(409);

    const sold = await counter(t, s2.id, staff);
    expect(sold.status).toBe(201);
    expect(await seatStatus(t.id, s2.id, u.token)).toBe('SOLD');
    expect(await seatStatus(t.id, s2.id)).toBe('SOLD');

    const m = await manifest(t.id, staff.token);
    expect(m.total).toBe(2);
    expect(m.passengers.map((p: { code: string }) => p.code).sort()).toEqual([code, sold.data.code].sort());
  });

  it('khách đang giữ ghế hoặc đơn chờ thanh toán: quầy thấy HELD, không bán được; khách hủy đơn chờ thì quầy bán được', async () => {
    const t = await newTrip();
    const [s1, s2] = await seatIdsOf(t.id);
    const u = await newUser();
    const staff = await newUser('STAFF');

    expect((await hold(t, s1.id, u.token)).status).toBeLessThan(300);
    expect(await seatStatus(t.id, s1.id, staff.token)).toBe('HELD');
    expect((await counter(t, s1.id, staff)).status).toBe(409);

    const pending = await online(t, s2.id, u, false);
    expect(await seatStatus(t.id, s2.id, staff.token)).toBe('HELD');
    expect((await counter(t, s2.id, staff)).status).toBe(409);
    expect((await call('POST', `/bookings/${pending}/cancel`, {}, u.token)).status).toBe(200);
    expect(await seatStatus(t.id, s2.id, staff.token)).toBe('AVAILABLE');
    expect((await counter(t, s2.id, staff)).status).toBe(201);
  });

  it('ghế quản trị khóa: cả online lẫn quầy đều không bán được', async () => {
    const t = await newTrip();
    const [s1] = await seatIdsOf(t.id);
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const u = await newUser();
    expect((await call('POST', `/trips/${t.id}/seats/${s1.id}/block`, { blocked: true }, admin.token)).status).toBe(200);
    expect(await seatStatus(t.id, s1.id)).toBe('BLOCKED');
    expect((await hold(t, s1.id, u.token)).status).toBe(409);
    expect((await counter(t, s1.id, staff)).status).toBe(409);
  });
});

describe('Hủy, đổi chuyến, hủy chuyến: ghế và danh sách hành khách cập nhật đúng', () => {
  it('khách hủy vé đã trả: ghế trống lại, quầy bán lại được, danh sách bỏ vé đã hủy', async () => {
    const t = await newTrip();
    const [s1] = await seatIdsOf(t.id);
    const u = await newUser();
    const staff = await newUser('STAFF');
    const code = await online(t, s1.id, u);
    expect((await call('POST', `/bookings/${code}/cancel`, {}, u.token)).status).toBe(200);
    expect(await seatStatus(t.id, s1.id)).toBe('AVAILABLE');
    expect((await manifest(t.id, staff.token)).total).toBe(0);
    const resold = await counter(t, s1.id, staff);
    expect(resold.status).toBe(201);
    expect((await manifest(t.id, staff.token)).passengers.map((p: { code: string }) => p.code)).toEqual([resold.data.code]);
  });

  it('đổi chuyến: ghế cũ trống, ghế mới SOLD; khách chuyển từ danh sách chuyến cũ sang chuyến mới', async () => {
    const t = await newTrip();
    const [s1] = await seatIdsOf(t.id);
    const u = await newUser();
    const staff = await newUser('STAFF');
    const code = await online(t, s1.id, u);

    const old = await db.trip.findUniqueOrThrow({ where: { id: t.id } });
    const nt = await db.trip.create({
      data: {
        routeId: old.routeId, busId: old.busId, departAt: new Date(old.departAt.getTime() + 864e5), arriveAt: new Date(old.arriveAt.getTime() + 864e5), basePrice: old.basePrice,
        tripSeats: { create: (await seatIdsOf(t.id)).map((s) => ({ seatId: s.id })) },
      },
    });
    const [n1] = await seatIdsOf(nt.id);
    expect((await call('POST', `/trips/${nt.id}/holds`, { seatIds: [n1.id] }, u.token)).status).toBeLessThan(300);
    expect((await call('POST', `/bookings/${code}/change`, { tripId: nt.id, seatIds: [n1.id] }, u.token)).status).toBe(200);

    expect(await seatStatus(t.id, s1.id)).toBe('AVAILABLE');
    expect(await seatStatus(nt.id, n1.id)).toBe('SOLD');
    expect((await manifest(t.id, staff.token)).total).toBe(0);
    expect((await manifest(nt.id, staff.token)).passengers.map((p: { code: string }) => p.code)).toEqual([code]);
    // Soát ở chuyến cũ báo sai chuyến
    const wrong = await call('POST', '/staff/checkin', { code, tripId: t.id }, staff.token);
    expect(wrong.code).toBe('WRONG_TRIP');
  });

  it('quản trị hủy chuyến: vé đã trả chờ hoàn, không soát được, không bán thêm được', async () => {
    const t = await newTrip();
    const [s1, s2] = await seatIdsOf(t.id);
    const u = await newUser();
    const admin = await newUser('ADMIN');
    const staff = await newUser('STAFF');
    const code = await online(t, s1.id, u);
    expect((await call('POST', `/trips/${t.id}/cancel`, {}, admin.token)).status).toBe(200);

    const b = await db.booking.findUniqueOrThrow({ where: { code }, include: { refunds: true } });
    expect(['NEEDS_REFUND', 'CANCELLED']).toContain(b.status);
    expect(b.refunds.reduce((s, r) => s + r.amount, 0)).toBe(100_000);
    await db.trip.update({ where: { id: t.id }, data: { departAt: new Date() } });
    expect((await call('POST', '/staff/checkin', { code, tripId: t.id }, staff.token)).status).toBe(409);
    expect((await hold(t, s2.id, u.token)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('Soát vé trong ngày chạy', () => {
  it('soát vé online và vé quầy của chuyến hôm nay: đếm đã lên xe đúng, vé đã soát không hủy được', async () => {
    const t = await newTrip();
    const [s1, s2] = await seatIdsOf(t.id);
    const u = await newUser();
    const staff = await newUser('STAFF');
    const code = await online(t, s1.id, u);
    const c2 = (await counter(t, s2.id, staff)).data.code as string;
    // Chuyến chạy ngay lúc này (đã bán xong trước giờ chạy)
    await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(), arriveAt: new Date(Date.now() + 72e5) } });

    expect((await call('POST', '/staff/checkin', { code: `DVX|${code}`, tripId: t.id }, staff.token)).status).toBe(200);
    let m = await manifest(t.id, staff.token);
    expect([m.total, m.checkedIn]).toEqual([2, 1]);
    expect((await call('POST', '/staff/checkin', { code: c2.toLowerCase(), tripId: t.id }, staff.token)).status).toBe(200);
    m = await manifest(t.id, staff.token);
    expect([m.total, m.checkedIn]).toEqual([2, 2]);
    expect((await call('POST', `/bookings/${code}/cancel`, {}, u.token)).status).toBe(409);
  });
});
