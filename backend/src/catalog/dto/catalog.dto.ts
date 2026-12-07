import { OmitType, PartialType } from '@nestjs/swagger';
import { StopType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { INT4_MAX, IsOmittable, IsYmd } from '../../common/validation';

export class StopDto {
  @IsString() @Length(2, 200) name: string;
  @IsString() @Length(2, 300) address: string;
  @IsEnum(StopType) type: StopType;
  /** Thứ tự trên tuyến, bắt đầu từ 1 */
  @IsInt() @Max(INT4_MAX) @Min(1) orderNo: number;
  /** Số phút so với giờ xuất bến */
  @IsOmittable() @IsInt() @Max(INT4_MAX) @Min(0) offsetMinutes?: number;
  @IsOptional() @IsLatitude() lat?: number;
  @IsOptional() @IsLongitude() lng?: number;
  /** Bắt buộc với điểm giữa đường (BOTH): thành phố để khách tìm chuyến theo chặng */
  @IsOptional() @IsString() @Length(2, 100) city?: string;
}

export class CreateRouteDto {
  @IsOptional() @IsInt() @Max(INT4_MAX) operatorId?: number;
  @IsString() @Length(2, 100) originCity: string;
  @IsString() @Length(2, 100) destinationCity: string;
  @IsOptional() @IsInt() @Max(INT4_MAX) @Min(1) distanceKm?: number;
  @IsOptional() @IsInt() @Max(INT4_MAX) @Min(1) durationMinutes?: number;

  @ValidateNested({ each: true })
  @Type(() => StopDto)
  @ArrayMinSize(2, { message: 'Tuyến cần ít nhất 1 điểm đón và 1 điểm trả' })
  stops: StopDto[];
}

export class UpdateRouteDto extends PartialType(OmitType(CreateRouteDto, ['operatorId'] as const), { skipNullProperties: false }) {
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class CreateSeatLayoutDto {
  @IsString() @Length(2, 100) name: string;
  @IsInt() @Min(1) @Max(2) floors: number;
  @IsInt() @Min(1) @Max(20) rows: number;
  @IsInt() @Min(1) @Max(6) cols: number;
}

export class UpdateSeatDto {
  /** Phụ thu so với giá chuyến (VNĐ), ví dụ tầng dưới +20.000 */
  @IsOmittable() @IsInt() @Min(0) @Max(2_000_000) priceExtra?: number;
  /** Ghế dành cho nữ */
  @IsOmittable() @IsBoolean() femaleOnly?: boolean;
}

export class CreateBusDto {
  @IsOptional() @IsInt() @Max(INT4_MAX) operatorId?: number;
  @IsString() @Length(4, 20) plateNumber: string;
  /** Ví dụ: Giường nằm 36 chỗ, Limousine 9 chỗ */
  @IsString() @Length(2, 100) busType: string;
  @IsInt() @Max(INT4_MAX) seatLayoutId: number;
  @IsOmittable() @IsArray() @IsString({ each: true }) amenities?: string[];
}

export class UpdateBusDto extends PartialType(OmitType(CreateBusDto, ['operatorId'] as const), { skipNullProperties: false }) {}

export class CreateTripDto {
  @IsInt() @Max(INT4_MAX) routeId: number;
  @IsInt() @Max(INT4_MAX) busId: number;
  /** ISO 8601, nên ghi rõ múi giờ: 2026-12-01T22:00:00+07:00 */
  @IsISO8601() departAt: string;
  @IsISO8601() arriveAt: string;
  /** Giá vé (VNĐ) */
  @IsInt() @Max(INT4_MAX) @Min(0) basePrice: number;
}

export class ScheduleDto {
  @IsInt() @Max(INT4_MAX) routeId: number;
  @IsInt() @Max(INT4_MAX) busId: number;
  /** Giờ khởi hành hằng ngày theo giờ Việt Nam, dạng HH:mm */
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Giờ dạng HH:mm' }) departTime: string;
  @IsInt() @Min(10) @Max(48 * 60) durationMinutes: number;
  @IsInt() @Max(INT4_MAX) @Min(0) basePrice: number;
  @IsOmittable() @IsBoolean() isActive?: boolean;
}

export class GenerateTripsDto {
  /** Tạo chuyến cho bao nhiêu ngày tới (tính từ hôm nay) */
  @IsInt() @Min(1) @Max(60) days: number;
}

export class SearchTripsDto {
  /** Điểm đi, ví dụ "Hồ Chí Minh" */
  @IsString() @Length(2, 100) from: string;
  /** Điểm đến, ví dụ "Đà Lạt" */
  @IsString() @Length(2, 100) to: string;
  /** Ngày đi theo giờ Việt Nam, dạng YYYY-MM-DD */
  @IsYmd() date: string;
  /** Lọc theo giờ khởi hành từ (0–23) */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) hourFrom?: number;
  /** Lọc theo giờ khởi hành đến (0–23) */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) hourTo?: number;
  @IsOptional() @IsString() busType?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Max(INT4_MAX) @Min(0) priceMin?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Max(INT4_MAX) @Min(0) priceMax?: number;
  /** Điểm đánh giá tối thiểu (1–5) */
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(5) minRating?: number;
  @IsOptional() @IsEnum(['time', 'price', 'seats', 'rating']) sort?: 'time' | 'price' | 'seats' | 'rating';
}

/** Danh sách chuyến cho quản trị/nhân viên: ?date=YYYY-MM-DD (giờ Việt Nam), bỏ trống = từ hôm qua trở đi */
export class ManageTripsQuery {
  @IsOptional() @IsYmd() date?: string;
}
