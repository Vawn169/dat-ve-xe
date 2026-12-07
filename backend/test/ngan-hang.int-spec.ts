import { book, call, db, link, newUser, pay, start, state, stop } from './helpers';

beforeAll(start);
afterAll(stop);

const bank = async (code: string, token: string) => call('POST', '/payments', { bookingCode: code, method: 'bank' }, token);

describe('Chuyển khoản QR ngân hàng', () => {
  it('trang thanh toán biết có những cách nào', async () => {
    const r = await call('GET', '/payments/methods');
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ gateway: 'mock', bank: { bankName: 'Ngan hang thu' } });
  });

  it('tạo mã QR có đúng số tiền, nội dung; bấm lại thì dùng lại giao dịch cũ', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const r = await bank(b.code, u.token);
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({
      method: 'bank',
      amount: Number(b.totalAmount),
      content: `DVX ${b.code}`,
      bank: { bankName: 'Ngan hang thu', accountNo: '0000000000', accountName: 'TAI KHOAN KIEM THU' },
    });
    expect(r.data.qr).toMatch(/^data:image\/png;base64,/);
    expect((await bank(b.code, u.token)).data.txnRef).toBe(r.data.txnRef);
    expect((await state(b.code)).payments).toEqual(['PENDING']);
  });

  it('chuyển khoản và cổng thanh toán là hai giao dịch riêng, không dùng lẫn của nhau', async () => {
    const u = await newUser();
    const b = (await book(u.token)).data;
    const t = (await bank(b.code, u.token)).data;
    const g = await link(b.code, u.token);
    expect(g.txnRef).not.toBe(t.txnRef);
    expect((await link(b.code, u.token)).txnRef).toBe(g.txnRef);
    expect((await bank(b.code, u.token)).data.txnRef).toBe(t.txnRef);
  });

  it('khách khác không tạo được mã chuyển khoản cho đơn của người ta', async () => {
    const u = await newUser();
    const other = await newUser();
    const b = (await book(u.token)).data;
    expect((await bank(b.code, other.token)).status).toBeGreaterThanOrEqual(400);
  });

  it('chỉ nhân viên/quản trị xem và xác nhận được; xác nhận xong vé được xuất, xác nhận lần 2 bị chặn', async () => {
    const u = await newUser();
    const staff = await newUser('STAFF');
    const b = (await book(u.token)).data;
    expect((await bank(b.code, u.token)).status).toBe(201);

    expect((await call('GET', '/payments/bank-pending', undefined, u.token)).status).toBe(403);
    const list = (await call('GET', '/payments/bank-pending', undefined, staff.token)).data as { id: number; booking: { code: string } }[];
    const row = list.find((x) => x.booking.code === b.code);
    expect(row).toBeDefined();

    expect((await call('POST', `/payments/${row!.id}/bank-confirm`, undefined, u.token)).status).toBe(403);
    const ok = await call('POST', `/payments/${row!.id}/bank-confirm`, undefined, staff.token);
    expect(ok.status).toBe(200);
    expect(ok.data).toEqual({ bookingCode: b.code, paymentStatus: 'SUCCESS', bookingStatus: 'PAID' });
    expect(await state(b.code)).toMatchObject({ booking: 'PAID', payments: ['SUCCESS'], seats: ['SOLD'] });

    expect((await call('POST', `/payments/${row!.id}/bank-confirm`, undefined, staff.token)).status).toBe(409);
    const after = (await call('GET', '/payments/bank-pending', undefined, staff.token)).data as { booking: { code: string } }[];
    expect(after.some((x) => x.booking.code === b.code)).toBe(false);
  });

  it('không dùng nút xác nhận chuyển khoản để duyệt giao dịch cổng thanh toán', async () => {
    const u = await newUser();
    const staff = await newUser('STAFF');
    const b = (await book(u.token)).data;
    await link(b.code, u.token);
    const p = await db.payment.findFirstOrThrow({ where: { booking: { code: b.code } } });
    expect((await call('POST', `/payments/${p.id}/bank-confirm`, undefined, staff.token)).status).toBe(404);
    expect((await state(b.code)).booking).not.toBe('PAID');
  });

  it('khách đã trả qua cổng, sau đó tiền chuyển khoản cũng về: đơn vẫn PAID, khoản thừa chờ hoàn', async () => {
    const u = await newUser();
    const staff = await newUser('STAFF');
    const b = (await book(u.token)).data;
    await bank(b.code, u.token);
    await pay(await link(b.code, u.token), u.token);
    const list = (await call('GET', '/payments/bank-pending', undefined, staff.token)).data as { id: number; booking: { code: string } }[];
    const row = list.find((x) => x.booking.code === b.code)!;
    const r = await call('POST', `/payments/${row.id}/bank-confirm`, undefined, staff.token);
    expect(r.data).toMatchObject({ paymentStatus: 'REFUND_DUE', bookingStatus: 'PAID' });
    expect(await state(b.code)).toMatchObject({ booking: 'PAID', payments: ['REFUND_DUE', 'SUCCESS'] });
  });
});
