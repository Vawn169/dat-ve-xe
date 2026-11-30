import { BOOKING_CUTOFF_MINUTES, pickupDeadline, tripDeadline } from './booking-cutoff';

describe('Hạn chót đặt vé theo điểm đón', () => {
  const depart = new Date('2026-11-25T16:00:00Z'); // 23:00 giờ Việt Nam
  const stops = [
    { type: 'PICKUP', offsetMinutes: 0 },
    { type: 'PICKUP', offsetMinutes: 20 }, // ví dụ Ngã Tư Ga 23:20
    { type: 'DROPOFF', offsetMinutes: 420 },
  ];
  it('điểm đón sau được đặt muộn hơn điểm đón đầu', () => {
    expect(pickupDeadline(depart, 0).getTime()).toBe(depart.getTime() - BOOKING_CUTOFF_MINUTES * 60_000);
    expect(pickupDeadline(depart, 20).getTime()).toBe(depart.getTime() + (20 - BOOKING_CUTOFF_MINUTES) * 60_000);
  });
  it('hạn của cả chuyến tính theo điểm đón cuối, bỏ qua điểm trả', () => {
    expect(tripDeadline(depart, stops)).toEqual(pickupDeadline(depart, 20));
  });
});
