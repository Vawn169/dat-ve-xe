import { book, call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

/** Vé đã thanh toán trên một chuyến mới. `todayRun`: dời giờ chạy về ngay lúc này (soát vé chỉ mở trong ngày xe chạy) */
async function paidTicket(todayRun = true) {
  const t = await newTrip();
  const u = await newUser();
  const b = (await book(u.token)).data;
  await pay(await link(b.code, u.token), u.token);
  if (todayRun) await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(), arriveAt: new Date(Date.now() + 72e5) } });
  return { t, u, code: b.code as string };
}
const checkedIn = async (code: string) =>
  (await db.bookingItem.findMany({ where: { booking: { code } } })).every((i) => i.checkedInAt !== null);

describe('Soát vé kiểm tra đúng chuyến', () => {
  it('đúng chuyến: ghi lên xe, quét lại báo đã soát', async () => {
    const staff = await newUser('STAFF');
    const { t, code } = await paidTicket();
    const r = await call('POST', '/staff/checkin', { code, tripId: t.id }, staff.token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ alreadyCheckedIn: false, ticket: { code, trip: { id: t.id } } });
    expect(await checkedIn(code)).toBe(true);
    expect((await call('POST', '/staff/checkin', { code, tripId: t.id }, staff.token)).data.alreadyCheckedIn).toBe(true);
  });

  it('sai chuyến: 409 WRONG_TRIP kèm chuyến thật của vé, không ghi lên xe', async () => {
    const staff = await newUser('STAFF');
    const { t, code } = await paidTicket();
    const other = await newTrip();
    const r = await call('POST', '/staff/checkin', { code: `DVX|${code}`, tripId: other.id }, staff.token);
    expect(r.status).toBe(409);
    expect(r.code).toBe('WRONG_TRIP');
    const trip = await db.trip.findUniqueOrThrow({ where: { id: t.id }, include: { route: true, bus: true } });
    const raw = await fetch(`${process.env.TEST_BASE}/staff/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staff.token}` },
      body: JSON.stringify({ code, tripId: other.id }),
    }).then((x) => x.json());
    expect(raw.error.details).toEqual({
      code,
      trip: {
        id: t.id,
        departAt: trip.departAt.toISOString(),
        originCity: trip.route.originCity,
        destinationCity: trip.route.destinationCity,
        route: `${trip.route.originCity} → ${trip.route.destinationCity}`,
        plateNumber: trip.bus.plateNumber,
      },
    });
    expect(await checkedIn(code)).toBe(false);
  });

  it('không gửi tripId: 400, không ghi lên xe (bắt buộc chọn chuyến)', async () => {
    const staff = await newUser('STAFF');
    const { code } = await paidTicket();
    const r = await call('POST', '/staff/checkin', { code }, staff.token);
    expect(r.status).toBe(400);
    expect(await checkedIn(code)).toBe(false);
  });

  it('chuyến không chạy hôm nay (3 ngày nữa hoặc hôm qua): 409 CHECKIN_NOT_OPEN, không ghi lên xe', async () => {
    const staff = await newUser('STAFF');
    for (const shift of [3 * 864e5, -864e5]) {
      const { t, code } = await paidTicket(false);
      await db.trip.update({ where: { id: t.id }, data: { departAt: new Date(Date.now() + shift), arriveAt: new Date(Date.now() + shift + 72e5) } });
      const r = await call('POST', '/staff/checkin', { code, tripId: t.id }, staff.token);
      expect(r.status).toBe(409);
      expect(r.code).toBe('CHECKIN_NOT_OPEN');
      expect(await checkedIn(code)).toBe(false);
    }
  });

  it('tripId sai kiểu: 400', async () => {
    const staff = await newUser('STAFF');
    for (const tripId of ['abc', 0, -1, 1.5, 99999999999]) expect((await call('POST', '/staff/checkin', { code: 'VE00000000', tripId }, staff.token)).status).toBe(400);
  });
});

describe('Vé đã lên xe không hủy/đổi được', () => {
  /** Vé chuyến 5 ngày nữa, đánh dấu đã lên xe thẳng trong database */
  async function boarded() {
    const { t, u, code } = await paidTicket(false);
    await db.bookingItem.updateMany({ where: { booking: { code } }, data: { checkedInAt: new Date() } });
    return { t, u, code };
  }

  it('khách tự hủy: 409, vé vẫn PAID, không có khoản hoàn', async () => {
    const { u, code } = await boarded();
    const r = await call('POST', `/bookings/${code}/cancel`, {}, u.token);
    expect(r.status).toBe(409);
    expect(r.code).toBe('BOOKING_NOT_CANCELLABLE');
    expect((await db.booking.findUniqueOrThrow({ where: { code } })).status).toBe('PAID');
    expect(await db.refund.count({ where: { booking: { code } } })).toBe(0);
  });

  it('nhân viên hủy theo chính sách: 409; hủy hoàn 100% (lỗi nhà xe): được', async () => {
    const { code } = await boarded();
    const staff = await newUser('STAFF');
    expect((await call('POST', `/bookings/${code}/cancel`, {}, staff.token)).status).toBe(409);
    const r = await call('POST', `/bookings/${code}/cancel`, { fullRefund: true }, staff.token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ status: 'CANCELLED', refundAmount: 100_000 });
  });

  it('đổi chuyến: 409 NOT_CHANGEABLE; vé trả về boarded=true, canChange=false, không có cancelQuote', async () => {
    const { u, code } = await boarded();
    const r = await call('POST', `/bookings/${code}/change`, { tripId: 999999, seatIds: [1] }, u.token);
    expect(r.status).toBe(409);
    expect(r.code).toBe('NOT_CHANGEABLE');
    const v = (await call('GET', `/bookings/${code}`, undefined, u.token)).data;
    expect(v).toMatchObject({ boarded: true, canChange: false, cancelQuote: null });
  });
});

describe('Mã vé chữ thường hoặc có khoảng trắng vẫn tìm được', () => {
  it('GET, hủy, đánh giá theo mã chữ thường: không 404', async () => {
    const { u, code } = await paidTicket(false);
    const lower = ` ${code.toLowerCase()} `;
    expect((await call('GET', `/bookings/${encodeURIComponent(lower)}`, undefined, u.token)).status).toBe(200);
    const staff = await newUser('STAFF');
    expect((await call('GET', `/bookings/${code.toLowerCase()}`, undefined, staff.token)).data.code).toBe(code);
    // đánh giá: chuyến chưa chạy nên 409, không phải 404
    expect((await call('POST', `/bookings/${code.toLowerCase()}/review`, { rating: 5 }, u.token)).status).toBe(409);
    expect((await call('POST', `/bookings/${code.toLowerCase()}/cancel`, {}, u.token)).status).toBe(200);
  });
});
