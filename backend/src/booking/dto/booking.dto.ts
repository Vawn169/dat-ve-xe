import { BookingChannel, BookingSource, BookingStatus, Gender } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { INT4_MAX, IsYmd } from '../../common/validation';

const PHONE = /^0\d{9}$/;
const PHONE_MSG = 'Số điện thoại phải gồm 10 số và bắt đầu bằng 0';

export class HoldSeatsDto {
  /** Danh sách id ghế (seatId trong sơ đồ) */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsInt({ each: true }) @Max(INT4_MAX, { each: true })
  seatIds: number[];
  /** Tuyến bán theo chặng: chặng khách định đi, để ghế đã bán chặng khác vẫn giữ được. Bỏ trống = cả tuyến. */
  @IsOptional() @IsInt() @Max(INT4_MAX) pickupStopId?: number;
  @IsOptional() @IsInt() @Max(INT4_MAX) dropoffStopId?: number;
}

/** Xem sơ đồ ghế cho một chặng (tuyến có điểm lên/xuống giữa đường) */
export class SeatMapQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(INT4_MAX) pickupStopId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(INT4_MAX) dropoffStopId?: number;
}

export class PassengerDto {
  @IsOptional() @IsString() @Length(0, 100) name?: string;
  @IsOptional() @IsEnum(Gender) gender?: Gender;
  @IsOptional() @IsInt() @Min(0) @Max(120) age?: number;
}

export class CreateBookingDto {
  @IsInt() @Max(INT4_MAX) tripId: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsInt({ each: true }) @Max(INT4_MAX, { each: true })
  seatIds: number[];

  @IsInt() @Max(INT4_MAX) pickupStopId: number;
  @IsInt() @Max(INT4_MAX) dropoffStopId: number;

  @IsString() @Length(2, 100) contactName: string;
  @Matches(PHONE, { message: PHONE_MSG }) contactPhone: string;
  @IsEmail() contactEmail: string;

  /** Thông tin hành khách theo đúng thứ tự seatIds (tên, giới tính, tuổi) */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PassengerDto)
  passengers?: PassengerDto[];

  /** (Cũ) tên hành khách theo thứ tự seatIds */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  passengerNames?: string[];

  /** Mã giảm giá (F12) */
  @IsOptional() @IsString() @Length(3, 20) couponCode?: string;
}

/** Bán vé tại quầy (F23): email không bắt buộc */
export class CounterBookingDto {
  @IsInt() @Max(INT4_MAX) tripId: number;
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsInt({ each: true }) @Max(INT4_MAX, { each: true }) seatIds: number[];
  @IsInt() @Max(INT4_MAX) pickupStopId: number;
  @IsInt() @Max(INT4_MAX) dropoffStopId: number;
  @IsString() @Length(2, 100) contactName: string;
  @Matches(PHONE, { message: PHONE_MSG }) contactPhone: string;
  @IsOptional() @ValidateIf((o) => o.contactEmail !== '') @IsEmail() contactEmail?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PassengerDto) passengers?: PassengerDto[];
}

export class LookupBookingDto {
  /** Mã vé, ví dụ VE7K3QZ9MP */
  @IsString() @Length(6, 20) code: string;
  @Matches(PHONE, { message: PHONE_MSG }) phone: string;
}

export class ListBookingsQuery {
  @IsOptional() @IsEnum(BookingStatus) status?: BookingStatus;
  @IsOptional() @Type(() => Number) @IsInt() @Max(INT4_MAX) tripId?: number;
  /** Tìm theo mã vé, số điện thoại, tên */
  @IsOptional() @IsString() q?: string;
  @IsOptional() @IsEnum(BookingChannel) channel?: BookingChannel;
  /** Nguồn đơn online: WEB (website) hoặc APP (ứng dụng) */
  @IsOptional() @IsEnum(BookingSource) source?: BookingSource;
  /** Ngày đặt từ / đến, theo giờ Việt Nam (YYYY-MM-DD) */
  @IsOptional() @IsYmd() from?: string;
  @IsOptional() @IsYmd() to?: string;
}

export class ChangeTripDto {
  @IsInt() @Max(INT4_MAX) tripId: number;
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsInt({ each: true }) @Max(INT4_MAX, { each: true }) seatIds: number[];
}

export class ReviewDto {
  @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() @Length(0, 1000) comment?: string;
}

export class AdminCancelDto {
  /** Hoàn toàn bộ tiền (khi lỗi từ phía nhà xe) thay vì theo chính sách */
  @IsOptional() @IsBoolean() fullRefund?: boolean;
}

export class CheckinDto {
  /** Mã vé hoặc nội dung mã QR (DVX|MAVE) */
  @IsString() @Length(6, 40) code: string;
  /** Chuyến nhân viên đang soát. Có gửi thì vé của chuyến khác bị từ chối (WRONG_TRIP); bỏ trống = không kiểm tra (app/web bản cũ) */
  @IsOptional() @IsInt() @Min(1) @Max(INT4_MAX) tripId?: number;
}

export class BlockSeatDto {
  @IsBoolean() blocked: boolean;
}
