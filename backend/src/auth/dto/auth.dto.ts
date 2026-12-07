import { Gender } from '@prisma/client';
import { IsEmail, IsEnum, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { IsOmittable } from '../../common/validation';

const PHONE = /^0\d{9}$/;
const PHONE_MSG = 'Số điện thoại phải gồm 10 số và bắt đầu bằng 0';

export class RegisterDto {
  /** Họ tên */
  @IsString()
  @Length(2, 100)
  fullName: string;

  @IsEmail({}, { message: 'Email không hợp lệ' })
  email: string;

  /** Số điện thoại 10 số, bắt đầu bằng 0 */
  @Matches(PHONE, { message: PHONE_MSG })
  phone: string;

  @IsString()
  @MinLength(8, { message: 'Mật khẩu tối thiểu 8 ký tự' })
  password: string;
}

export class LoginDto {
  @IsEmail()
  email: string;

  @IsString()
  password: string;
}

export class ForgotPasswordDto {
  @IsEmail({}, { message: 'Email không hợp lệ' })
  email: string;
}

export class ResetPasswordDto {
  @IsString() @Length(20, 200) token: string;
  @IsString() @MinLength(8, { message: 'Mật khẩu tối thiểu 8 ký tự' }) password: string;
}

export class UpdateProfileDto {
  @IsOmittable() @IsString() @Length(2, 100) fullName?: string;
  @IsOmittable() @Matches(PHONE, { message: PHONE_MSG }) phone?: string;
}

export class ChangePasswordDto {
  @IsString() currentPassword: string;
  @IsString() @MinLength(8, { message: 'Mật khẩu mới tối thiểu 8 ký tự' }) newPassword: string;
}

export class DeleteAccountDto {
  /** Nhập lại mật khẩu để chắc chắn chính chủ (tài khoản Google/Facebook: đặt mật khẩu qua "Quên mật khẩu" trước) */
  @IsString() @MaxLength(100) password: string;
}

export class SavedPassengerDto {
  @IsString() @Length(2, 100) fullName: string;
  @IsOptional() @Matches(PHONE, { message: PHONE_MSG }) phone?: string;
  @IsOptional() @IsEnum(Gender) gender?: Gender;
  @IsOptional() @IsInt() @Min(0) @Max(120) age?: number;
}

/** Đăng nhập bằng Google: ID token (credential) do Google Identity Services trả về */
export class GoogleLoginDto {
  @IsString() @Length(20, 4000) credential: string;
}

/** Đăng nhập bằng Facebook: access token do Facebook SDK trả về */
export class FacebookLoginDto {
  @IsString() @Length(20, 1000) accessToken: string;
}

export class RequestLoginCodeDto {
  @IsEmail({}, { message: 'Email không hợp lệ' }) email: string;
}

export class LoginWithCodeDto {
  @IsEmail({}, { message: 'Email không hợp lệ' }) email: string;
  @Matches(/^\d{6}$/, { message: 'Mã gồm 6 chữ số' }) code: string;
}
