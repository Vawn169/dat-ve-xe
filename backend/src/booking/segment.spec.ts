import { StopType } from '@prisma/client';
import { FULL_SPAN, isSegmented, segmentFare, spanOf } from './segment';

// Sài Gòn (2 điểm đón) → Bảo Lộc (điểm giữa, 180 phút) → Đà Lạt (2 điểm trả, tới nơi sau 420 phút)
const stops = [
  { id: 1, type: StopType.PICKUP, orderNo: 1, offsetMinutes: 0 },
  { id: 2, type: StopType.PICKUP, orderNo: 2, offsetMinutes: 30 },
  { id: 3, type: StopType.BOTH, orderNo: 3, offsetMinutes: 180 },
  { id: 4, type: StopType.DROPOFF, orderNo: 4, offsetMinutes: 400 },
  { id: 5, type: StopType.DROPOFF, orderNo: 5, offsetMinutes: 420 },
];

describe('Bán theo chặng', () => {
  it('chỉ tuyến có điểm giữa đường mới bán theo chặng', () => {
    expect(isSegmented(stops)).toBe(true);
    expect(isSegmented(stops.filter((s) => s.type !== StopType.BOTH))).toBe(false);
  });

  it('khoảng chặng theo số thứ tự điểm dừng; thiếu điểm thì là cả tuyến', () => {
    expect(spanOf(stops, 1, 3)).toEqual({ from: 1, to: 3 });
    expect(spanOf(stops, 3, 5)).toEqual({ from: 3, to: 5 });
    expect(spanOf(stops, undefined, 5)).toEqual(FULL_SPAN);
  });

  it('giá: trọn tuyến giữ nguyên, chặng giữa đường theo tỉ lệ thời gian, làm tròn lên 1.000đ', () => {
    expect(segmentFare(300_000, stops, 1, 5)).toBe(300_000);
    expect(segmentFare(300_000, stops, 2, 4)).toBe(300_000); // điểm đón/trả khác nhưng vẫn trọn tuyến
    expect(segmentFare(300_000, stops, 1, 3)).toBe(129_000); // 180/420 × 300.000 = 128.571
    expect(segmentFare(300_000, stops, 3, 5)).toBe(172_000); // 240/420 × 300.000 = 171.428
    expect(segmentFare(300_000, stops)).toBe(300_000);
  });

  it('giá không vượt giá cả tuyến, không dưới 1.000đ', () => {
    const near = [...stops.slice(0, 2), { id: 9, type: StopType.BOTH, orderNo: 3, offsetMinutes: 31 }, ...stops.slice(3)];
    expect(segmentFare(300_000, near, 2, 9)).toBe(1_000);
    expect(segmentFare(500, near, 1, 9)).toBe(500);
  });
});
