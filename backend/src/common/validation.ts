import { HttpStatus, Injectable, PipeTransform } from '@nestjs/common';
import { registerDecorator, ValidateIf } from 'class-validator';
import { AppException, ErrorCode } from './errors';

/** Số lớn nhất của cột INTEGER trong PostgreSQL; vượt quá thì truy vấn báo lỗi 500 */
export const INT4_MAX = 2_147_483_647;

/** Thay ParseIntPipe cho :id trên đường dẫn: số nguyên dương nằm trong giới hạn của database */
@Injectable()
export class ParseIdPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    const n = Number(value);
    if (!/^\d{1,10}$/.test(String(value)) || n < 1 || n > INT4_MAX) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Mã số trên đường dẫn không hợp lệ', HttpStatus.BAD_REQUEST);
    }
    return n;
  }
}

/** Ngày YYYY-MM-DD có thật trên lịch (2026-99-99 hay 2026-02-30 đều bị từ chối) */
export function isRealYmd(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '1970-01-01') return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const IsYmd = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isYmd',
    target: target.constructor,
    propertyName,
    validator: { validate: isRealYmd, defaultMessage: () => 'Ngày phải có thật và có dạng YYYY-MM-DD' },
  });

/** Được bỏ trống trường này, nhưng không được gửi null (khác @IsOptional: chấp nhận cả null) */
export const IsOmittable = () => ValidateIf((_o, v) => v !== undefined);
