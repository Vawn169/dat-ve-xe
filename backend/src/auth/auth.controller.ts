import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ParseIdPipe } from '../common/validation';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser, Public } from '../common/decorators/auth.decorators';
import { AuthService } from './auth.service';
import {
  ChangePasswordDto,
  DeleteAccountDto,
  FacebookLoginDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  LoginDto,
  LoginWithCodeDto,
  RegisterDto,
  RequestLoginCodeDto,
  ResetPasswordDto,
  SavedPassengerDto,
  UpdateProfileDto,
} from './dto/auth.dto';

@ApiTags('Xác thực & tài khoản')
@ApiBearerAuth()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  /** Các cách đăng nhập đang bật (Google/Facebook cần cấu hình mã ứng dụng trong .env) */
  @Public()
  @Get('providers')
  providers() {
    return this.auth.providers();
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('google')
  google(@Body() dto: GoogleLoginDto) {
    return this.auth.loginGoogle(dto.credential);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('facebook')
  facebook(@Body() dto: FacebookLoginDto) {
    return this.auth.loginFacebook(dto.accessToken);
  }

  /** Gửi mã 6 số qua email để đăng nhập không cần mật khẩu */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login-code')
  requestCode(@Body() dto: RequestLoginCodeDto) {
    return this.auth.requestLoginCode(dto.email);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login-code/verify')
  verifyCode(@Body() dto: LoginWithCodeDto) {
    return this.auth.loginWithCode(dto.email, dto.code);
  }

  /** F02: gửi email đặt lại mật khẩu */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('forgot-password')
  forgot(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('reset-password')
  reset(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  /** F03: sửa hồ sơ */
  @Patch('me')
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(user.id, dto);
  }

  @HttpCode(200)
  @Post('change-password')
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.id, dto);
  }

  /** Khách tự xóa tài khoản (cần nhập lại mật khẩu) */
  @HttpCode(200)
  @Post('me/delete')
  deleteAccount(@CurrentUser() user: AuthUser, @Body() dto: DeleteAccountDto) {
    return this.auth.deleteAccount(user.id, dto);
  }

    /** F04: hành khách thường đi */
  @Get('me/passengers')
  passengers(@CurrentUser() user: AuthUser) {
    return this.auth.listPassengers(user.id);
  }

  @Post('me/passengers')
  addPassenger(@CurrentUser() user: AuthUser, @Body() dto: SavedPassengerDto) {
    return this.auth.addPassenger(user.id, dto);
  }

  @Patch('me/passengers/:id')
  updatePassenger(@CurrentUser() user: AuthUser, @Param('id', ParseIdPipe) id: number, @Body() dto: SavedPassengerDto) {
    return this.auth.updatePassenger(user.id, id, dto);
  }

  @Delete('me/passengers/:id')
  removePassenger(@CurrentUser() user: AuthUser, @Param('id', ParseIdPipe) id: number) {
    return this.auth.removePassenger(user.id, id);
  }
}
