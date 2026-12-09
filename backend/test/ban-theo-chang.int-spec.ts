import { call, db, link, newTrip, newUser, pay, start, stop, uid } from './helpers';

beforeAll(start);
afterAll(stop);

/** Chuyến 100.000đ: Bến A (đón, phút 0) → Điểm giữa M (lên/xuống, phút 60) → Bến B (trả, phút 120) */
async function segmentedTrip() {
  const t = await newTrip();
  const trip = await db.trip.findUniqueOrThrow({ where: { id: t.id }, include: { route: true, tripSeats: { orderBy: { seatId: 'asc' } } } });
  await db.stop.update({ where: { id: t.dropoff }, data: { orderNo: 3 } });
  const city = `Giữa ${uid()}`;
  const mid = await db.stop.create({ data: { routeId: trip.routeId, name: 'Điểm giữa M', address: 'M', type: 'BOTH', orderNo: 2, offsetMinutes: 60, city } });
  return { id: t.id, a: t.pickup, m: mid.id, b: t.dropoff, city, route: trip.route, seat: trip.tripSeats[0].seatId };
}

async function buy(tripId: number, seatId: number, pickupStopId: number, dropoffStopId: number) {
  const u = await newUser();
  const h = await call('POST', `/trips/${tripId}/holds`, { seatIds: [seatId], pickupStopId, dropoffStopId }, u.token);
  if (h.status >= 400) return { u, status: h.status, code: h.code, booking: null };
  const r = await call('POST', '/bookings', { tripId, seatIds: [seatId], pickupStopId, dropoffStopId, contactName: 'Khách Chặng', contactPhone: '0911000004', contactEmail: `${uid()}@example.com` }, u.token);
  if (r.status >= 400) return { u, status: r.status, code: r.code, booking: null };
  const paid = await pay(await link(r.data.code, u.token), u.token);
  return { u, status: paid.status, code: undefined, booking: r.data, paid: paid.data };
}

const seatStatus = async (tripId: number, seatId: number, q = '') =>
  (await call('GET', `/trips/${tripId}/seats${q}`)).data.seats.find((s: { seatId: number }) => s.seatId === seatId);

describe('Bán vé theo chặng', () => {
  it('một ghế bán được hai chặng nối tiếp, không bán được chặng chồng lên', async () => {
    const t = await segmentedTrip();

    const first = await buy(t.id, t.seat, t.a, t.m);
    expect(first.booking.totalAmount).toBe(50_000); // 60/120 phút × 100.000đ
    expect(first.paid.bookingStatus).toBe('PAID');

    expect(await seatStatus(t.id, t.seat, `?pickupStopId=${t.m}&dropoffStopId=${t.b}`)).toMatchObject({ status: 'AVAILABLE', price: 50_000 });
    expect((await seatStatus(t.id, t.seat, `?pickupStopId=${t.a}&dropoffStopId=${t.b}`)).status).toBe('SOLD');
    expect((await seatStatus(t.id, t.seat)).status).toBe('SOLD'); // không chọn chặng = cả tuyến
    const map = (await call('GET', `/trips/${t.id}/seats?pickupStopId=${t.m}&dropoffStopId=${t.b}`)).data;
    expect(map.trip).toMatchObject({ segmented: true, fare: 50_000 });

    // Cả tuyến hoặc chặng chồng lên: không giữ được ghế
    expect((await buy(t.id, t.seat, t.a, t.b)).status).toBe(409);

    const second = await buy(t.id, t.seat, t.m, t.b);
    expect(second.paid.bookingStatus).toBe('PAID');
    const items = await db.bookingItem.findMany({ where: { tripSeat: { tripId: t.id, seatId: t.seat }, booking: { status: 'PAID' } } });
    expect(items).toHaveLength(2);

    // Khách chặng đầu hủy: ghế vẫn là đã bán (còn chặng sau), chặng đầu bán lại được
    await call('POST', `/bookings/${first.booking.code}/cancel`, {}, first.u.token);
    const ts = await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, seatId: t.seat } });
    expect(ts.status).toBe('SOLD');
    expect((await seatStatus(t.id, t.seat, `?pickupStopId=${t.a}&dropoffStopId=${t.m}`)).status).toBe('AVAILABLE');
    // Khách chặng sau hủy nốt: ghế trống hẳn
    await call('POST', `/bookings/${second.booking.code}/cancel`, {}, second.u.token);
    expect((await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, seatId: t.seat } })).status).toBe('AVAILABLE');
  });

  it('tiền về sau khi chặng chồng lên đã bán: đơn chuyển chờ hoàn, không bán trùng', async () => {
    const t = await segmentedTrip();
    // Khách 1 giữ và tạo đơn chặng A → B nhưng chưa trả
    const u1 = await newUser();
    await call('POST', `/trips/${t.id}/holds`, { seatIds: [t.seat], pickupStopId: t.a, dropoffStopId: t.b }, u1.token);
    const b1 = (await call('POST', '/bookings', { tripId: t.id, seatIds: [t.seat], pickupStopId: t.a, dropoffStopId: t.b, contactName: 'Khách 1', contactPhone: '0911000005', contactEmail: `${uid()}@example.com` }, u1.token)).data;
    const p1 = await link(b1.code, u1.token);
    // Hết giữ ghế, khách 2 mua chặng M → B
    await db.booking.update({ where: { id: (await db.booking.findUniqueOrThrow({ where: { code: b1.code } })).id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const { app } = await import('./helpers');
    const { HoldService } = await import('../src/booking/hold.service');
    await app.get(HoldService, { strict: false }).forceRelease(t.id, [t.seat]);
    expect((await buy(t.id, t.seat, t.m, t.b)).paid?.bookingStatus).toBe('PAID');
    // Tiền khách 1 về muộn: chặng A → B chồng lên M → B
    expect((await pay(p1, u1.token)).data.bookingStatus).toBe('NEEDS_REFUND');
  });

  it('tìm chuyến theo thành phố của điểm giữa đường: trả giá và chỗ trống của chặng', async () => {
    const t = await segmentedTrip();
    await buy(t.id, t.seat, t.m, t.b); // 1 ghế đã bán chặng sau
    const date = new Date((await db.trip.findUniqueOrThrow({ where: { id: t.id } })).departAt.getTime() + 7 * 36e5).toISOString().slice(0, 10);
    const find = async (from: string, to: string) =>
      ((await call('GET', `/trips?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${date}`)).data as { id: number }[]).find((x) => x.id === t.id) as any;

    const head = await find(t.route.originCity, t.city);
    expect(head.segment).toMatchObject({ fare: 50_000, toCity: t.city });
    expect(head.availableSeats).toBe(80); // chặng đầu chưa ai mua
    expect(head.dropoffs.map((s: { id: number }) => s.id)).toEqual([t.m]);

    const tail = await find(t.city, t.route.destinationCity);
    expect(tail.segment).toMatchObject({ fare: 50_000, fromCity: t.city });
    expect(tail.availableSeats).toBe(79);
    expect(tail.pickups.map((s: { id: number }) => s.id)).toEqual([t.m]);

    const full = await find(t.route.originCity, t.route.destinationCity);
    expect(full.segment).toBeNull();
    expect(full.availableSeats).toBe(79);
  });

  it('điểm giữa đường phải có thành phố', async () => {
    const admin = await newUser('ADMIN');
    const body = {
      originCity: `Đi ${uid()}`,
      destinationCity: `Đến ${uid()}`,
      stops: [
        { name: 'Bến A', address: 'Địa chỉ A', type: 'PICKUP', orderNo: 1 },
        { name: 'Giữa', address: 'Địa chỉ M', type: 'BOTH', orderNo: 2, offsetMinutes: 60 },
        { name: 'Bến B', address: 'Địa chỉ B', type: 'DROPOFF', orderNo: 3, offsetMinutes: 120 },
      ],
    };
    expect((await call('POST', '/routes', body, admin.token)).status).toBe(400);
    body.stops[1] = { ...body.stops[1], city: 'Bảo Lộc' } as unknown as (typeof body.stops)[1];
    const ok = await call('POST', '/routes', body, admin.token);
    expect([ok.status, ok.code]).toEqual([201, undefined]);
  });
});
