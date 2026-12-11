// Kiểu dữ liệu khớp với phản hồi của backend (xem http://localhost:3000/api/docs)

export type Role = 'CUSTOMER' | 'STAFF' | 'ADMIN';
export type Gender = 'MALE' | 'FEMALE' | 'OTHER';

export interface User {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  role: Role;
}

export interface Stop {
  id: number;
  name: string;
  address: string;
  type: 'PICKUP' | 'DROPOFF' | 'BOTH';
  orderNo: number;
  /** Thành phố của điểm giữa đường (BOTH) */
  city?: string | null;
  offsetMinutes: number;
  lat: number | null;
  lng: number | null;
}

export interface RouteInfo {
  id: number;
  originCity: string;
  destinationCity: string;
  durationMinutes: number | null;
  distanceKm: number | null;
  isActive: boolean;
  stops: Stop[];
}

export interface TripSummary {
  id: number;
  departAt: string;
  arriveAt: string;
  basePrice: number;
  busType: string;
  amenities: string[];
  operatorName: string;
  operatorId: number;
  routeId: number;
  operatorLogo: string | null;
  /** Ảnh xe, ảnh đầu là ảnh đại diện */
  photos: string[];
  totalSeats: number;
  pickups: (TripStopBrief & { open?: boolean })[];
  bookingDeadline?: string;
  cutoffMinutes?: number;
  dropoffs: TripStopBrief[];
  originCity: string;
  destinationCity: string;
  availableSeats: number;
  rating: number | null;
  ratingCount: number;
  /** Khách đi một chặng (lên/xuống ở điểm giữa đường): giờ lên/xuống và giá của chặng */
  segment?: { fromCity: string; toCity: string; departAt: string; arriveAt: string; fare: number } | null;
}

export interface TripStopBrief {
  id: number;
  name: string;
  offsetMinutes: number;
}

export interface TripDetail {
  id: number;
  routeId: number;
  departAt: string;
  arriveAt: string;
  basePrice: number;
  status: string;
  route: { originCity: string; destinationCity: string; stops: Stop[]; operator: { name: string; hotline: string | null; logoUrl: string | null } };
  bus: { busType: string; plateNumber: string; amenities: string[]; photos: string[] };
  /** Ngừng bán online trước giờ đón bao nhiêu phút */
  bookingCutoffMinutes?: number;
}

export interface ReviewList {
  average: number | null;
  count: number;
  reviews: { id: number; rating: number; comment: string | null; createdAt: string; tripDate: string; author: string }[];
}

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'HELD_BY_ME' | 'SOLD' | 'BLOCKED';

export interface Seat {
  seatId: number;
  code: string;
  floor: number;
  rowNo: number;
  colNo: number;
  price: number;
  femaleOnly: boolean;
  status: SeatStatus;
}

export interface SeatMap {
  /** segmented: tuyến có điểm lên/xuống giữa đường (bán theo chặng); fare: giá chặng đang xem, chưa cộng phụ thu ghế */
  trip: { id: number; departAt: string; basePrice: number; busType: string; originCity: string; destinationCity: string; status: string; segmented?: boolean; fare?: number };
  layout: { floors: number; rows: number; cols: number };
  holdTtlSeconds: number;
  seats: Seat[];
}

export type BookingStatus = 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED' | 'EXPIRED' | 'PAYMENT_FAILED' | 'NEEDS_REFUND';

export interface Booking {
  code: string;
  status: BookingStatus;
  channel: 'ONLINE' | 'COUNTER';
  /** Đơn online: WEB (website) hoặc APP (ứng dụng điện thoại); đơn tại quầy là null */
  source?: 'WEB' | 'APP' | null;
  subtotal: number;
  discountAmount: number;
  couponCode: string | null;
  totalAmount: number;
  refundAmount: number | null;
  /** Từng lần trả tiền lại cho khách */
  refunds?: { amount: number; reason: RefundReason; status: RefundStatus; createdAt: string; processedAt: string | null }[];
  expiresAt: string;
  createdAt: string;
  changedFromTripId: number | null;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  /** Có hành khách đã lên xe: khách không hủy/đổi được */
  boarded?: boolean;
  canChange: boolean;
  changeRule?: string;
  cancelQuote?: { allowed: boolean; feePercent: number; fee: number; refund: number } | null;
  canReview: boolean;
  review: { rating: number; comment: string | null } | null;
  trip: {
    id: number;
    routeId: number;
    departAt: string;
    arriveAt: string;
    originCity: string;
    destinationCity: string;
    operatorName?: string;
    busType: string;
    plateNumber: string;
    status: string;
  };
  pickupStop: { id: number; name: string; address: string; lat: number | null; lng: number | null };
  dropoffStop: { id: number; name: string; address: string; lat: number | null; lng: number | null };
  seats: { seatId: number; code: string; passengerName: string | null; gender: Gender | null; age: number | null; price: number; checkedIn: boolean }[];
  cancelFee?: number;
  feePercent?: number;
}

export interface SavedPassenger {
  id: number;
  fullName: string;
  phone: string | null;
  gender: Gender | null;
  age: number | null;
}

/** Ghế đã chọn chuyển sang bước tiếp theo */
export interface PickedSeats {
  tripId: number;
  seatIds: number[];
  seatCodes: string[];
  femaleOnly: boolean[];
  prices: number[];
  pickupStopId: number;
  dropoffStopId: number;
  expiresAt: number;
}
export type CheckoutDraft = PickedSeats;

export type RefundReason = 'CANCEL' | 'TRIP_CANCELLED' | 'CHANGE_TRIP' | 'OVERPAID';
export type RefundStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'MANUAL';
