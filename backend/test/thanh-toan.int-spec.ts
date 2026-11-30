import { BookingService } from '../src/booking/booking.service';
import { app, book, call, db, link, newCoupon, newTrip, newUser, pay, secondPayment, start, state, stop, used } from './helpers';

beforeAll(start);
afterAll(stop);

describe('Thanh toán', () => {
  it('3.1 bấm thanh toán lần nữa thì dùng lại giao dịch cũ', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const first = await link(b.code, u.token);
    expect((await link(b.code, u.token)).txnRef).toBe(first.txnRef);
    expect((await state(b.code)).payments).toEqual(['PENDING']);
  });

  it('3.1 bấm thanh toán 5 lần CÙNG LÚC cũng chỉ có 1 giao dịch', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const links = await Promise.all(Array.from({ length: 5 }, () => link(b.code, u.token)));
    expect(new Set(links.map((l) => l.txnRef)).size).toBe(1);
    expect(new Set(links.map((l) => l.paymentUrl)).size).toBe(1);
    expect((await state(b.code)).payments).toEqual(['PENDING']);
  });

  it('3.1 thanh toán thất bại thì tạo được giao dịch mới để thử lại', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p1 = await link(b.code, u.token);
    await pay(p1, u.token, 'fail');
    const p2 = await link(b.code, u.token);
    expect(p2.txnRef).not.toBe(p1.txnRef);
    expect((await pay(p2, u.token)).data.bookingStatus).toBe('PAID');
    expect((await state(b.code)).payments).toEqual(['FAILED', 'SUCCESS']);
  });

  it('tiền về trên link từng báo thất bại vẫn được ghi nhận', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    await pay(p, u.token, 'fail');
    expect((await pay(p, u.token)).data.bookingStatus).toBe('PAID');
  });

  it('3.1 trả trùng lần 2: đơn vẫn PAID, khoản thừa chờ hoàn riêng và chỉ xác nhận hoàn được 1 lần', async () => {
    const u = await newUser();
    const admin = await newUser('ADMIN');
    const b = (await book(u.token)).data;
    const p1 = await link(b.code, u.token);
    const p2 = await secondPayment(b.code);
    await pay(p1, u.token);
    expect((await pay(p2, u.token)).data.paymentStatus).toBe('REFUND_DUE');
    expect(await state(b.code)).toMatchObject({ booking: 'PAID', payments: ['REFUND_DUE', 'SUCCESS'], seats: ['SOLD'] });

    expect((await call('GET', '/payments/refund-due', undefined, u.token)).status).toBe(403);
    expect((await call('POST', `/payments/${p2.id}/refunded`, undefined, u.token)).status).toBe(403);
    const due = (await call('GET', '/payments/refund-due', undefined, admin.token)).data;
    expect(due).toEqual(expect.arrayContaining([expect.objectContaining({ id: p2.id, amount: p2.amount })]));
    expect((await call('POST', `/payments/${p2.id}/refunded`, undefined, admin.token)).status).toBe(200);
    expect((await call('POST', `/payments/${p2.id}/refunded`, undefined, admin.token)).status).toBe(404);
  });

  it('bổ sung 1: hai giao dịch báo thành công CÙNG LÚC không làm hỏng đơn (8 đơn)', async () => {
    for (let i = 0; i < 8; i++) {
      const u = await newUser();
      const b = (await book(u.token)).data;
      const p1 = await link(b.code, u.token);
      const p2 = await secondPayment(b.code);
      await Promise.all([pay(p1, u.token), pay(p2, u.token)]);
      expect(await state(b.code)).toMatchObject({ booking: 'PAID', payments: ['REFUND_DUE', 'SUCCESS'], seats: ['SOLD'] });
    }
  });

  it('cùng một giao dịch báo về 10 lần cùng lúc chỉ xử lý 1 lần', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    const rs = await Promise.all(Array.from({ length: 10 }, () => pay(p, u.token)));
    expect(rs.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(rs.filter((r) => !r.data.duplicate)).toHaveLength(1);
    expect(await state(b.code)).toMatchObject({ booking: 'PAID', payments: ['SUCCESS'] });
    expect(await db.mailLog.count({ where: { subject: { contains: b.code } } })).toBe(1);
  });

  it('bổ sung 2: hủy vé đã trả trùng thì khoản thừa KHÔNG bị ghi là đã hoàn', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p1 = await link(b.code, u.token);
    const p2 = await secondPayment(b.code);
    await pay(p1, u.token);
    await pay(p2, u.token);
    expect((await call('POST', `/bookings/${b.code}/cancel`, {}, u.token)).status).toBe(200);
    expect(await state(b.code)).toMatchObject({ booking: 'CANCELLED', refund: 90_000, payments: ['REFUNDED', 'REFUND_DUE'], seats: ['AVAILABLE'] });
  });

  it('bổ sung 3: đơn đã hủy mà link cũ vẫn trả tiền: đơn giữ nguyên CANCELLED, tiền chờ hoàn', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    await call('POST', `/bookings/${b.code}/cancel`, {}, u.token);
    expect((await pay(p, u.token)).data.paymentStatus).toBe('REFUND_DUE');
    expect(await state(b.code)).toMatchObject({ booking: 'CANCELLED', payments: ['REFUND_DUE'], seats: ['AVAILABLE'] });
  });

  it('hủy đơn và trả tiền cùng lúc: không bao giờ mất dấu khoản tiền (6 đơn)', async () => {
    for (let i = 0; i < 6; i++) {
      const u = await newUser();
      const b = (await book(u.token)).data;
      const p = await link(b.code, u.token);
      await Promise.all([pay(p, u.token), call('POST', `/bookings/${b.code}/cancel`, {}, u.token)]);
      const s = await state(b.code);
      expect(s).toMatchObject({ booking: 'CANCELLED', seats: ['AVAILABLE'] });
      // Hủy trước: khoản tiền chờ hoàn riêng. Trả trước rồi hủy: hoàn theo chính sách.
      if (s.payments[0] === 'REFUNDED') expect(s.refund).toBe(90_000);
      else expect(s.payments).toEqual(['REFUND_DUE']);
    }
  });

  it('bổ sung 5: API thanh toán giả lập bắt buộc đăng nhập và phải là chủ đơn', async () => {
    const u = await newUser();
    const other = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    expect((await pay(p)).status).toBe(401);
    expect((await pay(p, other.token)).status).toBe(404);
    expect((await state(b.code)).booking).toBe('PENDING_PAYMENT');
  });

  it('bổ sung 7: lỗi giữa chừng thì không ghi gì, cổng báo lại vẫn giao được vé', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const p = await link(b.code, u.token);
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION kt_loi() RETURNS trigger AS $f$ BEGIN RAISE EXCEPTION 'loi gia lap'; END $f$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS kt_loi ON trip_seats`);
    await db.$executeRawUnsafe(`CREATE TRIGGER kt_loi BEFORE UPDATE ON trip_seats FOR EACH ROW EXECUTE FUNCTION kt_loi()`);
    try {
      expect((await pay(p, u.token)).status).toBe(500);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER kt_loi ON trip_seats`);
      await db.$executeRawUnsafe(`DROP FUNCTION kt_loi()`);
    }
    expect(await state(b.code)).toMatchObject({ booking: 'PENDING_PAYMENT', payments: ['PENDING'] });
    expect((await pay(p, u.token)).data.bookingStatus).toBe('PAID');
  });

  it('CSDL chặn cứng: không thể có 2 giao dịch SUCCESS trên một đơn', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    await pay(await link(b.code, u.token), u.token);
    const p2 = await secondPayment(b.code);
    await expect(db.payment.update({ where: { id: p2.id }, data: { status: 'SUCCESS' } })).rejects.toThrow();
  });

  it('hủy chuyến cùng lúc khách trả tiền: tiền luôn được hoàn hoặc chờ hoàn (4 chuyến)', async () => {
    const admin = await newUser('ADMIN');
    for (let i = 0; i < 4; i++) {
      const t = await newTrip();
      const u = await newUser();
      const b = (await book(u.token)).data;
      const p = await link(b.code, u.token);
      await Promise.all([pay(p, u.token), call('POST', `/trips/${t.id}/cancel`, {}, admin.token)]);
      const s = await state(b.code);
      expect(s).toMatchObject({ booking: 'CANCELLED', seats: ['AVAILABLE'] });
      if (s.payments[0] === 'REFUNDED') expect(s.refund).toBe(100_000);
      else expect(s.payments).toEqual(['REFUND_DUE']);
    }
    await newTrip();
  });

  it('bán tại quầy vẫn ghi đúng 1 giao dịch tiền mặt', async () => {
    const t = await newTrip();
    const staff = await newUser('STAFF');
    const seat = (await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id }, orderBy: { seatId: 'asc' } })).seatId;
    await call('POST', `/trips/${t.id}/holds`, { seatIds: [seat] }, staff.token);
    const r = await call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seat], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token);
    expect(r.data.status).toBe('PAID');
    expect(await state(r.data.code)).toMatchObject({ payments: ['SUCCESS'], seats: ['SOLD'] });
  });
});

describe('3.2 Lượt dùng mã giảm giá', () => {
  it('5 khách đặt cùng lúc với mã chỉ có 1 lượt: đúng 1 đơn được, không vượt sau khi trả tiền', async () => {
    const c = await newCoupon();
    const us = await Promise.all(Array.from({ length: 5 }, () => newUser()));
    const rs = await Promise.all(us.map((u) => book(u.token, { couponCode: c.code })));
    const okIdx = rs.map((r, i) => (r.data ? i : -1)).filter((i) => i >= 0);
    expect(okIdx).toHaveLength(1);
    expect(rs.filter((r) => r.code === 'COUPON_INVALID')).toHaveLength(4);
    const i = okIdx[0];
    expect((await pay(await link(rs[i].data.code, us[i].token), us[i].token)).data.bookingStatus).toBe('PAID');
    expect(await used(c.id)).toBe(1);
  });

  it('hủy đơn chờ, hủy vé đã trả hoặc đơn hết hạn đều trả lại đúng 1 lượt', async () => {
    const c = await newCoupon();
    const u = await newUser();
    const cancel = (code: string) => call('POST', `/bookings/${code}/cancel`, {}, u.token);

    const a = (await book(u.token, { couponCode: c.code })).data;
    expect(await used(c.id)).toBe(1);
    await Promise.all([cancel(a.code), cancel(a.code)]);
    expect(await used(c.id)).toBe(0);

    const b = (await book(u.token, { couponCode: c.code })).data;
    await pay(await link(b.code, u.token), u.token);
    await cancel(b.code);
    expect(await used(c.id)).toBe(0);

    const d = (await book((await newUser()).token, { couponCode: c.code })).data;
    await db.booking.update({ where: { code: d.code }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const svc = app.get(BookingService, { strict: false });
    await Promise.all([svc.expirePending(), svc.expirePending()]);
    expect((await state(d.code)).booking).toBe('EXPIRED');
    expect(await used(c.id)).toBe(0);
  });

  it('đơn hết hạn mà tiền về muộn: còn lượt thì giao vé, hết lượt thì chờ hoàn, không bao giờ vượt lượt', async () => {
    const svc = app.get(BookingService, { strict: false });
    for (const taken of [false, true]) {
      const c = await newCoupon();
      const u = await newUser();
      const b = (await book(u.token, { couponCode: c.code })).data;
      const p = await link(b.code, u.token);
      await db.booking.update({ where: { code: b.code }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await svc.expirePending();
      if (taken) await book((await newUser()).token, { couponCode: c.code });
      expect((await pay(p, u.token)).data.bookingStatus).toBe(taken ? 'NEEDS_REFUND' : 'PAID');
      expect(await used(c.id)).toBe(1);
    }
  });
});
