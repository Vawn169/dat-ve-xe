import { PAYMENT_PROVIDER, PaymentProvider } from '../src/payment/providers/payment-provider';
import { REFUND_MAX_ATTEMPTS, RefundService } from '../src/payment/refund.service';
import { app, book, call, db, link, newTrip, newUser, pay, secondPayment, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const refunds = () => app.get(RefundService, { strict: false });
const provider = () => app.get<PaymentProvider>(PAYMENT_PROVIDER, { strict: false });
const rows = (bookingCode: string) => db.refund.findMany({ where: { booking: { code: bookingCode } }, orderBy: { id: 'asc' } });

async function paidBooking() {
  const u = await newUser();
  const b = (await book(u.token)).data;
  await pay(await link(b.code, u.token), u.token);
  return { u, b };
}

describe('Hoàn tiền tự động', () => {
  afterEach(() => jest.restoreAllMocks());

  it('khách hủy vé: ghi yêu cầu hoàn cùng lúc hủy, gửi cổng xong thì khách thấy đã hoàn', async () => {
    const { u, b } = await paidBooking();
    const r = await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    expect(r.data.refundAmount).toBe(90_000);
    expect(await rows(b.code)).toEqual([expect.objectContaining({ amount: 90_000, reason: 'CANCEL', status: 'PENDING' })]);

    await refunds().processDue();
    const [x] = await rows(b.code);
    expect(x).toMatchObject({ status: 'SUCCESS', attempts: 1 });
    expect(x.providerRef).toMatch(/^MOCK-/);
    const mine = (await call('GET', '/bookings/me', undefined, u.token)).data.find((v: { code: string }) => v.code === b.code);
    expect(mine.refunds).toEqual([expect.objectContaining({ amount: 90_000, status: 'SUCCESS', reason: 'CANCEL' })]);
  });

  it('trả trùng: khoản thừa được hoàn 100% và giao dịch chuyển REFUNDED', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p1 = await link(b.code, u.token);
    const p2 = await secondPayment(b.code);
    await pay(p1, u.token);
    await pay(p2, u.token);
    expect(await rows(b.code)).toEqual([expect.objectContaining({ amount: p2.amount, reason: 'OVERPAID', status: 'PENDING' })]);
    await refunds().processDue();
    expect((await rows(b.code))[0].status).toBe('SUCCESS');
    expect((await db.payment.findUniqueOrThrow({ where: { id: p2.id } })).status).toBe('REFUNDED');
  });

  it('nhà xe hủy chuyến: mỗi vé đã trả được hoàn đủ, vé chưa trả không có yêu cầu hoàn', async () => {
    const admin = await newUser('ADMIN');
    const t = await newTrip();
    const { b } = await paidBooking();
    const waiting = (await book((await newUser()).token)).data;
    await call('POST', `/trips/${t.id}/cancel`, {}, admin.token);
    expect(await rows(b.code)).toEqual([expect.objectContaining({ amount: 100_000, reason: 'TRIP_CANCELLED' })]);
    expect(await rows(waiting.code)).toEqual([]);
  });

  it('bán tại quầy (tiền mặt): chờ nhân viên trả tay, chỉ xác nhận được 1 lần', async () => {
    const staff = await newUser('STAFF');
    const admin = await newUser('ADMIN');
    const t = await newTrip();
    const seat = await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, status: 'AVAILABLE' }, orderBy: { seatId: 'asc' } });
    await call('POST', `/trips/${t.id}/holds`, { seatIds: [seat.seatId] }, staff.token);
    const sold = await call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seat.seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000003' }, staff.token);
    await call('POST', `/bookings/${sold.data.code}/cancel`, { fullRefund: true }, admin.token);
    const [x] = await rows(sold.data.code);
    expect(x).toMatchObject({ status: 'MANUAL', amount: 100_000 });

    await refunds().processDue();
    expect((await rows(sold.data.code))[0].status).toBe('MANUAL'); // không gửi cổng

    const cust = await newUser();
    expect((await call('GET', '/payments/refunds', undefined, cust.token)).status).toBe(403);
    expect((await call('GET', '/payments/refunds?status=XYZ', undefined, staff.token)).status).toBe(400);
    const list = (await call('GET', '/payments/refunds?status=MANUAL', undefined, staff.token)).data;
    expect(list).toEqual(expect.arrayContaining([expect.objectContaining({ id: x.id, payment: expect.objectContaining({ provider: 'cash' }) })]));

    const done = await call('POST', `/payments/refunds/${x.id}/done`, { note: 'Trả tiền mặt tại quầy' }, staff.token);
    expect(done.data).toMatchObject({ status: 'SUCCESS', providerRef: 'Trả tiền mặt tại quầy' });
    expect((await call('POST', `/payments/refunds/${x.id}/done`, {}, staff.token)).status).toBe(409);
    expect((await call('POST', '/payments/refunds/2147483647/done', {}, staff.token)).status).toBe(404);
    expect((await db.refund.findUniqueOrThrow({ where: { id: x.id } })).processedById).toBe(staff.id);
  });

  it('cổng lỗi tạm thời: thử lại lùi dần, quá số lần thì chờ người xử lý, quản trị bấm thử lại được', async () => {
    const admin = await newUser('ADMIN');
    const { u, b } = await paidBooking();
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    const spy = jest.spyOn(provider(), 'refund').mockResolvedValue({ ok: false, retry: true, message: 'Cổng bận' });

    await refunds().processDue();
    let [x] = await rows(b.code);
    expect(x).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'Cổng bận' });
    expect(x.nextTryAt.getTime()).toBeGreaterThan(Date.now());
    await refunds().processDue(); // chưa tới lượt: không gửi
    const mineCalls = () => spy.mock.calls.filter(([i]) => i.orderInfo.includes(b.code)).length;
    expect(mineCalls()).toBe(1);

    await db.refund.update({ where: { id: x.id }, data: { attempts: REFUND_MAX_ATTEMPTS - 1, nextTryAt: new Date(Date.now() - 1000) } });
    await refunds().processDue();
    [x] = await rows(b.code);
    expect(x).toMatchObject({ status: 'FAILED', attempts: REFUND_MAX_ATTEMPTS });

    // Bảng việc của quản trị đếm yêu cầu đang lỗi
    expect((await call('GET', '/admin/tasks', undefined, admin.token)).data.refundDue).toBeGreaterThanOrEqual(1);

    expect((await call('POST', `/payments/refunds/${x.id}/retry`, undefined, (await newUser('STAFF')).token)).status).toBe(403);
    spy.mockRestore();
    const again = await call('POST', `/payments/refunds/${x.id}/retry`, undefined, admin.token);
    expect(again.data).toMatchObject({ status: 'SUCCESS', attempts: 1 });
    expect((await call('POST', `/payments/refunds/${x.id}/retry`, undefined, admin.token)).status).toBe(409);
  });

  it('cổng từ chối hẳn: không thử lại, chờ người xử lý ngay', async () => {
    const { u, b } = await paidBooking();
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    jest.spyOn(provider(), 'refund').mockResolvedValue({ ok: false, retry: false, message: 'VNPay 91: không tìm thấy giao dịch' });
    await refunds().processDue();
    expect((await rows(b.code))[0]).toMatchObject({ status: 'FAILED', attempts: 1 });
  });

  it('hai lượt chạy cùng lúc không gửi trùng một yêu cầu', async () => {
    const { u, b } = await paidBooking();
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    const spy = jest.spyOn(provider(), 'refund');
    const [x] = await rows(b.code);
    await Promise.all([refunds().processOne(x.id), refunds().processOne(x.id), refunds().processDue()]);
    expect(spy.mock.calls.filter(([i]) => i.orderInfo.includes(b.code))).toHaveLength(1);
  });

  it('không hoàn quá số tiền đã trả', async () => {
    const { u, b } = await paidBooking();
    const booking = await db.booking.findUniqueOrThrow({ where: { code: b.code }, include: { payments: true } });
    // Giả sử trước đó đã hoàn 95.000đ (đổi sang chỗ rẻ hơn): hủy vé chỉ còn hoàn được 5.000đ
    await db.refund.create({ data: { paymentId: booking.payments[0].id, bookingId: booking.id, amount: 95_000, reason: 'CHANGE_TRIP', status: 'SUCCESS' } });
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    expect((await rows(b.code)).map((r) => r.amount)).toEqual([95_000, 5_000]);
  });
});
