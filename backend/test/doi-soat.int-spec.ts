// Mục 12: đối soát cuối ngày cho người nhà: tiền mặt theo nhân viên, chuyển khoản đã xác nhận, tiền hoàn đã trả, còn nợ khách.
// Tính theo lúc tiền vào / ra trong ngày (đếm két), không theo ngày xe chạy.
import { book, call, db, link, newTrip, newUser, pay, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const vnToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
type Staff = { id: number; token: string };

async function counterSale(t: { id: number; pickup: number; dropoff: number }, staff: Staff) {
  const seat = await db.tripSeat.findFirstOrThrow({ where: { tripId: t.id, status: 'AVAILABLE' }, orderBy: { seatId: 'asc' } });
  await call('POST', `/trips/${t.id}/holds`, { seatIds: [seat.seatId] }, staff.token);
  const r = await call('POST', '/staff/bookings', { tripId: t.id, seatIds: [seat.seatId], pickupStopId: t.pickup, dropoffStopId: t.dropoff, contactName: 'Khách Quầy', contactPhone: '0911000002' }, staff.token);
  expect(r.status).toBe(201);
  return r.data.code as string;
}

describe('Đối soát cuối ngày', () => {
  it('tiền mặt theo nhân viên (trừ tiền hoàn trả tay), chuyển khoản đã xác nhận, cổng online, còn nợ khách', async () => {
    const admin = await newUser('ADMIN');
    const a = await newUser('STAFF', { fullName: 'Nhân viên An' });
    const b = await newUser('STAFF', { fullName: 'Nhân viên Bình' });
    const get = async (token = admin.token, date = vnToday()) => call('GET', `/admin/finance/reconcile?date=${date}`, undefined, token);
    const before = (await get()).data;

    const t = await newTrip();
    await counterSale(t, a);
    await counterSale(t, a);
    const cb = await counterSale(t, b);
    // Khách chuyển khoản, An xác nhận
    const u = await newUser();
    const bk = (await book(u.token)).data;
    const pay1 = (await call('POST', '/payments', { bookingCode: bk.code, method: 'bank' }, u.token)).data;
    const pid = (await db.payment.findUniqueOrThrow({ where: { txnRef: pay1.txnRef } })).id;
    expect((await call('POST', `/payments/${pid}/bank-confirm`, {}, a.token)).status).toBe(200);
    // Khách online qua cổng
    const on = (await book(u.token)).data;
    await pay(await link(on.code, u.token), u.token);
    // Vé quầy của Bình bị hủy (hoàn 100%): chờ trả tay → còn nợ khách
    await call('POST', `/bookings/${cb}/cancel`, { fullRefund: true }, admin.token);

    const mid = (await get()).data;
    const staffRow = (s: { staffs: { staffId: number }[] }, id: number) => s.staffs.find((x) => x.staffId === id) as any;
    expect(staffRow(mid, a.id)).toMatchObject({ name: 'Nhân viên An', cashTickets: 2, cash: 200_000, cashRefunded: 0, cashToHandIn: 200_000, bankConfirmed: 100_000 });
    expect(staffRow(mid, b.id)).toMatchObject({ cashTickets: 1, cash: 100_000, cashRefunded: 0, cashToHandIn: 100_000 });
    expect(mid.totals.cash - before.totals.cash).toBe(300_000);
    expect(mid.totals.bank - before.totals.bank).toBe(100_000);
    expect(mid.totals.online - before.totals.online).toBe(100_000);
    expect(mid.totals.received - before.totals.received).toBe(500_000);
    expect(mid.owed.find((x: { code: string }) => x.code === cb)).toMatchObject({ amount: 100_000, status: 'MANUAL', provider: 'cash' });
    expect(mid.totals.owed - before.totals.owed).toBe(100_000);

    // Bình trả lại tiền mặt cho khách: hết nợ, tiền Bình phải nộp còn 0
    const rf = await db.refund.findFirstOrThrow({ where: { booking: { code: cb } } });
    expect((await call('POST', `/payments/refunds/${rf.id}/done`, {}, b.token)).status).toBe(200);
    const end = (await get()).data;
    expect(staffRow(end, b.id)).toMatchObject({ cash: 100_000, cashRefunded: 100_000, cashToHandIn: 0 });
    expect(end.owed.find((x: { code: string }) => x.code === cb)).toBeUndefined();
    expect(end.totals.refunded - mid.totals.refunded).toBe(100_000);
    expect(end.totals.net).toBe(end.totals.received - end.totals.refunded);

    // Ngày khác không lẫn số; chỉ quản trị viên xem được; ngày sai thì 400
    expect(staffRow((await get(admin.token, '2020-01-01')).data, a.id)).toBeUndefined();
    expect((await get(a.token)).status).toBe(403);
    expect((await get(admin.token, '2026-02-30')).status).toBe(400);
  });
});
