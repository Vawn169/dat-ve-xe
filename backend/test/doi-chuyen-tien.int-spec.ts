import { book, call, db, link, newCoupon, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

/** Chuyến khác cùng tuyến, cùng xe, chạy sau 1 ngày, giá cơ bản `basePrice` */
async function sameRouteTrip(tripId: number, basePrice: number) {
  const t = await db.trip.findUniqueOrThrow({ where: { id: tripId }, include: { bus: { include: { layout: { include: { seats: true } } } } } });
  const departAt = new Date(t.departAt.getTime() + 864e5);
  const seats = t.bus.layout.seats;
  const nt = await db.trip.create({
    data: {
      routeId: t.routeId, busId: t.busId, departAt, arriveAt: new Date(departAt.getTime() + 72e5), basePrice,
      tripSeats: { create: seats.map((s) => ({ seatId: s.id })) },
    },
  });
  return { id: nt.id, seatId: seats[0].id };
}

async function changeToCheaper(token: string, code: string, tripId: number) {
  const nt = await sameRouteTrip(tripId, 80_000);
  expect((await call('POST', `/trips/${nt.id}/holds`, { seatIds: [nt.seatId] }, token)).status).toBeLessThan(300);
  const r = await call('POST', `/bookings/${code}/change`, { tripId: nt.id, seatIds: [nt.seatId] }, token);
  expect(r.status).toBe(200);
  return r;
}

const refunded = async (code: string) => (await db.refund.findMany({ where: { booking: { code } } })).reduce((s, r) => s + r.amount, 0);

describe('Đổi sang chuyến rẻ hơn: giá vé giảm theo', () => {
  it('không mã giảm giá: 100.000đ → 80.000đ, hủy sau đó tính phí trên 80.000đ', async () => {
    const t = await newTrip();
    const u = await newUser();
    const b = (await book(u.token)).data;
    await pay(await link(b.code, u.token), u.token);

    const r = await changeToCheaper(u.token, b.code, t.id);
    expect(r.data.totalAmount).toBe(80_000);
    expect(await refunded(b.code)).toBe(20_000);

    const c = await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    expect(c.status).toBe(200);
    expect(c.data.cancelFee).toBe(8_000);
    // Tổng hoàn = đã trả 100.000 − phí hủy 8.000
    expect(await refunded(b.code)).toBe(92_000);
  });

  it('có mã giảm 10.000đ: trả 90.000đ, đổi xuống 70.000đ, hủy hoàn tổng 83.000đ', async () => {
    const t = await newTrip();
    const u = await newUser();
    const coupon = await newCoupon({ amount: 10_000 });
    const b = (await book(u.token, { couponCode: coupon.code })).data;
    expect(b.totalAmount).toBe(90_000);
    await pay(await link(b.code, u.token), u.token);

    const r = await changeToCheaper(u.token, b.code, t.id);
    expect(r.data).toMatchObject({ totalAmount: 70_000, discountAmount: 10_000, subtotal: 80_000 });
    expect(await refunded(b.code)).toBe(20_000);

    const c = await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    expect(c.data.cancelFee).toBe(7_000);
    expect(await refunded(b.code)).toBe(83_000);
  });
});
