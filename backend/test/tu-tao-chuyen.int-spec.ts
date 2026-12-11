// Chuyến tự sinh từ lịch chạy mỗi ngày: không còn cảnh hết chuyến vì quên bấm "Tạo chuyến".
import { CatalogService } from '../src/catalog/catalog.service';
import { app, db, newTrip, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const catalog = () => app.get(CatalogService, { strict: false });

describe('Tự tạo chuyến từ lịch chạy', () => {
  it('chạy tự động: luôn có chuyến cho đủ số ngày tới, chạy lại không tạo trùng, lịch tắt thì không tạo', async () => {
    const t = await db.trip.findUniqueOrThrow({ where: { id: (await newTrip()).id } });
    const on = await db.tripSchedule.create({ data: { routeId: t.routeId, busId: t.busId, departTime: '23:59', durationMinutes: 120, basePrice: 100_000 } });
    const off = await db.tripSchedule.create({ data: { routeId: t.routeId, busId: t.busId, departTime: '23:58', durationMinutes: 120, basePrice: 100_000, isActive: false } });

    const first = await catalog().autoGenerateTrips(3);
    expect(first?.created).toBeGreaterThanOrEqual(3);
    // 23:59 giờ VN hôm nay chưa qua (trừ khi chạy test đúng phút đó) + 2 ngày tới
    expect(await db.trip.count({ where: { scheduleId: on.id } })).toBe(3);
    expect(await db.trip.count({ where: { scheduleId: off.id } })).toBe(0);
    const seats = await db.tripSeat.count({ where: { trip: { scheduleId: on.id } } });
    expect(seats).toBe(3 * 80);

    const again = await catalog().autoGenerateTrips(3);
    expect(again?.created).toBe(0);
    expect(await db.trip.count({ where: { scheduleId: on.id } })).toBe(3);
  });

  it('AUTO_TRIP_DAYS=0 thì tắt tự tạo', async () => {
    const before = await db.trip.count();
    expect(await catalog().autoGenerateTrips(0)).toBeNull();
    expect(await db.trip.count()).toBe(before);
  });
});
