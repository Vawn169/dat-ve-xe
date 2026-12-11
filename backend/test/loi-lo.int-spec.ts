import { RefundService } from '../src/payment/refund.service';
import { app, book, call, db, link, newTrip, newUser, pay, secondPayment, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const ymd = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

describe('Chi phí chuyến và lời/lỗ', () => {
  it('doanh thu = tiền thực nhận trừ tiền đã hoàn xong; lời = doanh thu − chi phí', async () => {
    const admin = await newUser('ADMIN');
    const t = await newTrip();
    const u = await newUser();

    // Vé A 100.000đ, khách trả trùng thêm 100.000đ (khoản thừa được hoàn hết)
    const a = (await book(u.token)).data;
    const pa = await link(a.code, u.token);
    const dup = await secondPayment(a.code);
    await pay(pa, u.token);
    await pay(dup, u.token);
    // Vé B 100.000đ rồi hủy: hoàn 90.000đ, nhà xe giữ 10.000đ phí hủy
    const b = (await book(u.token)).data;
    await pay(await link(b.code, u.token), u.token);
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    await app.get(RefundService, { strict: false }).processDue();

    const add = (body: unknown) => call('POST', `/admin/finance/trips/${t.id}/costs`, body, admin.token);
    expect((await add({ category: 'FUEL', amount: 50_000, note: 'Dầu' })).status).toBe(201);
    expect((await add({ category: 'DRIVER', amount: 30_000 })).status).toBe(201);
    expect((await add({ category: 'FUEL', amount: 0 })).status).toBe(400);
    expect((await add({ category: 'XYZ', amount: 1000 })).status).toBe(400);
    expect((await add({ category: 'FUEL', amount: 1.5 })).status).toBe(400);
    expect((await call('POST', '/admin/finance/trips/2147483647/costs', { category: 'FUEL', amount: 1000 }, admin.token)).status).toBe(404);

    const { departAt } = await db.trip.findUniqueOrThrow({ where: { id: t.id } });
    const day = ymd(departAt);
    const r = (await call('GET', `/admin/finance/profit?from=${day}&to=${day}`, undefined, admin.token)).data;
    const row = r.trips.find((x: { tripId: number }) => x.tripId === t.id);
    expect(row).toMatchObject({ revenue: 110_000, cost: 80_000, profit: 30_000, tickets: 1, hasCost: true });
    expect(r.routes.find((x: { routeId: number }) => x.routeId === row.routeId)).toMatchObject({ trips: 1, revenue: 110_000, cost: 80_000, profit: 30_000 });
    expect(r.costByCategory.FUEL).toBeGreaterThanOrEqual(50_000);

    const detail = (await call('GET', `/admin/finance/trips/${t.id}/costs`, undefined, admin.token)).data;
    expect(detail.costs.map((c: { category: string; amount: number }) => [c.category, c.amount])).toEqual([['FUEL', 50_000], ['DRIVER', 30_000]]);
  });

  it('chép chi phí chuyến trước cùng tuyến, xóa khoản chi, kiểm tra quyền và khoảng ngày', async () => {
    const admin = await newUser('ADMIN');
    const t1 = await newTrip();
    const first = await db.trip.findUniqueOrThrow({ where: { id: t1.id } });
    const t2 = await db.trip.create({
      data: { routeId: first.routeId, busId: first.busId, departAt: new Date(first.departAt.getTime() + 86_400_000), arriveAt: new Date(first.arriveAt.getTime() + 86_400_000), basePrice: first.basePrice },
    });
    const copy = (id: number) => call('POST', `/admin/finance/trips/${id}/costs/copy-last`, undefined, admin.token);
    expect((await copy(t2.id)).status).toBe(404); // chuyến trước chưa có chi phí
    await call('POST', `/admin/finance/trips/${t1.id}/costs`, { category: 'TOLL', amount: 40_000 }, admin.token);
    await call('POST', `/admin/finance/trips/${t1.id}/costs`, { category: 'STATION', amount: 20_000 }, admin.token);
    expect((await copy(t2.id)).data).toEqual({ copiedFromTripId: t1.id, count: 2 });
    expect((await copy(t2.id)).status).toBe(409);
    expect((await copy(t1.id)).status).toBe(409);

    const costs = (await call('GET', `/admin/finance/trips/${t2.id}/costs`, undefined, admin.token)).data.costs;
    expect(costs.map((c: { amount: number }) => c.amount)).toEqual([40_000, 20_000]);
    expect((await call('DELETE', `/admin/finance/costs/${costs[0].id}`, undefined, admin.token)).status).toBe(200);
    expect((await call('DELETE', `/admin/finance/costs/${costs[0].id}`, undefined, admin.token)).status).toBe(404);

    const day = ymd(t2.departAt);
    const r = (await call('GET', `/admin/finance/profit?from=${day}&to=${day}`, undefined, admin.token)).data;
    expect(r.trips.find((x: { tripId: number }) => x.tripId === t2.id)).toMatchObject({ revenue: 0, cost: 20_000, profit: -20_000 });

    const staff = await newUser('STAFF');
    expect((await call('GET', `/admin/finance/profit?from=${day}&to=${day}`, undefined, staff.token)).status).toBe(403);
    expect((await call('GET', '/admin/finance/profit?from=2026-01-01&to=2026-12-31', undefined, admin.token)).status).toBe(400);
    expect((await call('GET', '/admin/finance/profit?from=2026-12-10&to=2026-12-01', undefined, admin.token)).status).toBe(400);
    expect((await call('GET', '/admin/finance/profit?from=2026-02-30&to=2026-03-01', undefined, admin.token)).status).toBe(400);
  });
});
