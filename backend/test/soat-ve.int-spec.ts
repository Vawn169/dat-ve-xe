import { book, call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

/** Vé đã thanh toán trên một chuyến mới */
async function paidTicket() {
  const t = await newTrip();
  const u = await newUser();
  const b = (await book(u.token)).data;
  await pay(await link(b.code, u.token), u.token);
  return { t, code: b.code as string };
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

  it('không gửi tripId: chạy như cũ (app/web bản cũ)', async () => {
    const staff = await newUser('STAFF');
    const { code } = await paidTicket();
    const r = await call('POST', '/staff/checkin', { code }, staff.token);
    expect(r.status).toBe(200);
    expect(r.data.alreadyCheckedIn).toBe(false);
    expect(await checkedIn(code)).toBe(true);
  });

  it('tripId sai kiểu: 400', async () => {
    const staff = await newUser('STAFF');
    for (const tripId of ['abc', 0, -1, 1.5, 99999999999]) expect((await call('POST', '/staff/checkin', { code: 'VE00000000', tripId }, staff.token)).status).toBe(400);
  });
});
