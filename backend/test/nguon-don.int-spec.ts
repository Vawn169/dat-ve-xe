import { book, call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);

it('ghi nguồn đơn: website, ứng dụng (header X-Client: app), tại quầy để trống; lọc và thống kê theo nguồn', async () => {
  const t = await newTrip();
  const u = await newUser();
  const staff = await newUser('STAFF');
  const admin = await newUser('ADMIN');

  const web = (await book(u.token)).data;
  const app = (await book(u.token, {}, { 'X-Client': 'App' })).data;
  const other = (await book(u.token, {}, { 'X-Client': 'zalo' })).data;
  expect([web.source, app.source, other.source]).toEqual(['WEB', 'APP', 'WEB']);
  expect(web.channel).toBe('ONLINE');
  for (const b of [web, app]) await pay(await link(b.code, u.token), u.token);

  const seatId = (await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, status: 'AVAILABLE' }, orderBy: { seatId: 'asc' } })).seatId; // book() lấy ghế từ cuối danh sách
  await call('POST', `/trips/${t.id}/holds`, { seatIds: [seatId] }, staff.token);
  const counter = (await call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token)).data;
  expect([counter.channel, counter.source]).toEqual(['COUNTER', null]);

  // Ứng dụng xem lại đơn của mình vẫn thấy nguồn
  expect((await call('GET', `/bookings/${app.code}`, undefined, u.token)).data.source).toBe('APP');

  const list = (await call('GET', `/bookings?source=APP&tripId=${t.id}`, undefined, admin.token)).data;
  const codes = (list.items ?? list).map((b: { code: string }) => b.code);
  expect(codes).toEqual([app.code]);
  expect((await call('GET', '/bookings?source=XYZ', undefined, admin.token)).status).toBe(400);

  const day = ymd(new Date(Date.now() + 5 * 864e5));
  const s = (await call('GET', `/admin/stats?from=${day}&to=${day}`, undefined, admin.token)).data;
  const mine = Object.fromEntries(s.byChannel.map((x: { name: string; bookings: number }) => [x.name, x.bookings]));
  expect(mine.APP).toBeGreaterThanOrEqual(1);
  expect(mine.COUNTER).toBeGreaterThanOrEqual(1);
  expect(mine.WEB).toBeGreaterThanOrEqual(1);
  expect(Object.keys(mine).every((k) => ['WEB', 'APP', 'COUNTER'].includes(k))).toBe(true);
});
