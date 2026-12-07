import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

export const PASSWORD = 'Matkhau@123';
export const db = new PrismaClient();
export const uid = () => randomBytes(5).toString('hex');
export let app: INestApplication;
let base = '';
let hash = '';
let trip: { id: number; pickup: number; dropoff: number };
let seatIds: number[] = [];

export async function start() {
  app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app);
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/api`;
  process.env.TEST_BASE = base; // cho kiểm thử cần tải file
  hash = await bcrypt.hash(PASSWORD, 4);
  await newTrip();
}

export async function stop() {
  await app.close();
  await db.$disconnect();
}

export async function call(method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await r.json().catch(() => null)) as any;
  return { status: r.status, data: json?.data, code: json?.error?.code as string | undefined, headers: r.headers };
}

/** Chuyến mới 5 ngày nữa chạy, 80 ghế, giá 100.000đ */
export async function newTrip() {
  const n = uid();
  const operator = await db.operator.create({ data: { name: `Nhà xe ${n}` } });
  const route = await db.route.create({
    data: {
      operatorId: operator.id,
      originCity: `Đi ${n}`,
      destinationCity: `Đến ${n}`,
      stops: {
        create: [
          { name: 'Bến A', address: 'A', type: 'PICKUP', orderNo: 1, offsetMinutes: 0 },
          { name: 'Bến B', address: 'B', type: 'DROPOFF', orderNo: 2, offsetMinutes: 120 },
        ],
      },
    },
    include: { stops: { orderBy: { orderNo: 'asc' } } },
  });
  const layout = await db.seatLayout.create({
    data: {
      name: n, floors: 1, rows: 20, cols: 4,
      seats: { create: Array.from({ length: 80 }, (_, i) => ({ code: `A${i + 1}`, floor: 1, rowNo: Math.floor(i / 4) + 1, colNo: (i % 4) + 1 })) },
    },
    include: { seats: true },
  });
  const bus = await db.bus.create({ data: { operatorId: operator.id, plateNumber: n, busType: 'Ghế ngồi', seatLayoutId: layout.id } });
  const departAt = new Date(Date.now() + 5 * 864e5);
  const t = await db.trip.create({
    data: {
      routeId: route.id, busId: bus.id, departAt, arriveAt: new Date(departAt.getTime() + 72e5), basePrice: 100_000,
      tripSeats: { create: layout.seats.map((s) => ({ seatId: s.id })) },
    },
  });
  trip = { id: t.id, pickup: route.stops[0].id, dropoff: route.stops[1].id };
  seatIds = layout.seats.map((s) => s.id);
  return trip;
}

export async function newUser(role: Role = 'CUSTOMER', extra: Record<string, unknown> = {}) {
  const email = (extra.email as string) ?? `${uid()}@example.com`;
  const user = await db.user.create({ data: { fullName: 'Khách Thử', phone: '0911000001', passwordHash: hash, role, ...extra, email } });
  return { id: user.id, email, token: (await call('POST', '/auth/login', { email, password: PASSWORD })).data?.accessToken as string };
}

export async function book(token: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const seatId = seatIds.pop()!;
  const h = await call('POST', `/trips/${trip.id}/holds`, { seatIds: [seatId] }, token);
  if (h.status >= 400) throw new Error(`Không giữ được ghế: ${h.code}`);
  return call(
    'POST',
    '/bookings',
    { tripId: trip.id, seatIds: [seatId], pickupStopId: trip.pickup, dropoffStopId: trip.dropoff, contactName: 'Khách Thử', contactPhone: '0911000001', contactEmail: `${uid()}@example.com`, ...extra },
    token,
    headers,
  );
}

export const link = async (code: string, token: string) => (await call('POST', '/payments', { bookingCode: code }, token)).data as { txnRef: string; amount: number; paymentUrl: string };
export const pay = (p: { txnRef: string; amount: number }, token?: string, result = 'success') =>
  call('GET', `/payments/mock/pay?txnRef=${p.txnRef}&amount=${p.amount}&result=${result}`, undefined, token);

/** Giao dịch thứ hai đang chờ của cùng đơn: giống link cũ khách đã mở từ trước khi có bản sửa */
export async function secondPayment(code: string) {
  const b = await db.booking.findUniqueOrThrow({ where: { code } });
  return db.payment.create({ data: { bookingId: b.id, provider: 'mock', txnRef: `${code}-${uid()}`, amount: b.totalAmount } });
}

export async function state(code: string) {
  const b = await db.booking.findUniqueOrThrow({ where: { code }, include: { payments: true, items: { include: { tripSeat: true } } } });
  return { booking: b.status as string, refund: b.refundAmount, payments: b.payments.map((p) => p.status as string).sort(), seats: b.items.map((i) => i.tripSeat.status as string) };
}

export const newCoupon = (data: Record<string, unknown> = {}) =>
  db.coupon.create({ data: { code: `KT${uid().toUpperCase()}`, amount: 10_000, usageLimit: 1, validFrom: new Date(Date.now() - 864e5), validTo: new Date(Date.now() + 864e5), ...data } });
export const used = async (id: number) => (await db.coupon.findUniqueOrThrow({ where: { id } })).usedCount;
