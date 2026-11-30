import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, User } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomInt } from 'crypto';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { MailService, mailLayout } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ChangePasswordDto, LoginDto, RegisterDto, ResetPasswordDto, SavedPassengerDto, UpdateProfileDto } from './dto/auth.dto';

const RESET_TTL_MINUTES = 30;
const LOGIN_CODE_TTL_MINUTES = 10;
const LOGIN_CODE_MAX_ATTEMPTS = 5;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService {
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {
    this.frontendUrl = config.get<string>('FRONTEND_URL') ?? 'http://localhost:5173';
  }

  async register(dto: RegisterDto) {
    const passwordHash = await bcrypt.hash(dto.password, 10);
    try {
      const user = await this.prisma.user.create({
        data: { fullName: dto.fullName, email: dto.email.toLowerCase(), phone: dto.phone, passwordHash },
      });
      return this.issueToken(user);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppException(ErrorCode.EMAIL_TAKEN, 'Email đã được đăng ký', HttpStatus.CONFLICT);
      }
      throw e;
    }
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new AppException(ErrorCode.INVALID_CREDENTIALS, 'Email hoặc mật khẩu không đúng', HttpStatus.UNAUTHORIZED);
    }
    if (user.isLocked) {
      throw new AppException(ErrorCode.ACCOUNT_LOCKED, 'Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.', HttpStatus.FORBIDDEN);
    }
    return this.issueToken(user);
  }

  // ---------- Đăng nhập bằng Google / Facebook / mã qua email ----------

  /** Cách đăng nhập nào đang bật (frontend dựa vào đây để hiện nút) */
  providers() {
    return {
      google: this.config.get<string>('GOOGLE_CLIENT_ID') || null,
      facebook: this.config.get<string>('FACEBOOK_APP_ID') || null,
      emailCode: true,
    };
  }

  /** Google: frontend gửi lên mã ID token (credential) lấy từ nút "Đăng nhập bằng Google" */
  async loginGoogle(credential: string) {
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID');
    if (!clientId) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Chưa cấu hình đăng nhập Google (GOOGLE_CLIENT_ID)', HttpStatus.SERVICE_UNAVAILABLE);
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const t = (await r.json().catch(() => ({}))) as { aud?: string; sub?: string; email?: string; email_verified?: string | boolean; name?: string; exp?: string };
    const verified = t.email_verified === true || t.email_verified === 'true';
    if (!r.ok || t.aud !== clientId || !t.sub || !t.email || !verified || Number(t.exp ?? 0) * 1000 < Date.now()) {
      throw new AppException(ErrorCode.INVALID_CREDENTIALS, 'Không xác minh được tài khoản Google', HttpStatus.UNAUTHORIZED);
    }
    return this.socialLogin('google', t.sub, t.email, t.name ?? t.email.split('@')[0]);
  }

  /** Facebook: frontend gửi access token lấy từ Facebook SDK; backend tự kiểm tra token thuộc đúng ứng dụng */
  async loginFacebook(accessToken: string) {
    const appId = this.config.get<string>('FACEBOOK_APP_ID');
    const secret = this.config.get<string>('FACEBOOK_APP_SECRET');
    if (!appId || !secret) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Chưa cấu hình đăng nhập Facebook (FACEBOOK_APP_ID, FACEBOOK_APP_SECRET)', HttpStatus.SERVICE_UNAVAILABLE);
    const dbg = (await (await fetch(`https://graph.facebook.com/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${appId}|${secret}`)).json().catch(() => ({}))) as {
      data?: { is_valid?: boolean; app_id?: string; user_id?: string };
    };
    if (!dbg.data?.is_valid || dbg.data.app_id !== appId || !dbg.data.user_id) {
      throw new AppException(ErrorCode.INVALID_CREDENTIALS, 'Không xác minh được tài khoản Facebook', HttpStatus.UNAUTHORIZED);
    }
    const me = (await (await fetch(`https://graph.facebook.com/me?fields=id,name,email&access_token=${encodeURIComponent(accessToken)}`)).json().catch(() => ({}))) as { id?: string; name?: string; email?: string };
    if (!me.email) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Tài khoản Facebook chưa cho phép chia sẻ email. Hãy cấp quyền email hoặc dùng cách đăng nhập khác.', HttpStatus.BAD_REQUEST);
    }
    return this.socialLogin('facebook', dbg.data.user_id, me.email, me.name ?? me.email.split('@')[0]);
  }

  /** Tìm theo id Google/Facebook; chưa có thì liên kết với tài khoản cùng email; chưa có nữa thì tạo mới */
  private async socialLogin(provider: 'google' | 'facebook', providerId: string, email: string, fullName: string) {
    const key = provider === 'google' ? 'googleId' : 'facebookId';
    const mail = email.toLowerCase();
    let user = await this.prisma.user.findFirst({ where: { [key]: providerId } });
    if (!user) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: mail } });
      user = byEmail
        ? await this.prisma.user.update({ where: { id: byEmail.id }, data: { [key]: providerId } })
        : await this.prisma.user.create({
            // Tài khoản mới chưa có mật khẩu: đặt mật khẩu ngẫu nhiên, muốn dùng mật khẩu thì vào "Quên mật khẩu"
            data: { fullName, email: mail, phone: '', passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 10), [key]: providerId },
          });
    }
    if (user.isLocked) throw new AppException(ErrorCode.ACCOUNT_LOCKED, 'Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.', HttpStatus.FORBIDDEN);
    return this.issueToken(user);
  }

  /** Gửi mã 6 số qua email để đăng nhập không cần mật khẩu. Luôn trả cùng thông báo (không lộ email có tồn tại không). */
  async requestLoginCode(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (user && !user.isLocked) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await this.prisma.loginCode.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }); // mã cũ hết hiệu lực
      await this.prisma.loginCode.create({ data: { userId: user.id, codeHash: sha256(`${user.id}:${code}`), expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MINUTES * 60_000) } });
      await this.mail.send({
        to: user.email,
        subject: `Mã đăng nhập ĐặtVéXe: ${code}`,
        html: mailLayout('Mã đăng nhập', `<p>Xin chào ${user.fullName},</p><p>Mã đăng nhập của bạn là:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>Mã dùng được 1 lần trong ${LOGIN_CODE_TTL_MINUTES} phút. Nếu không phải bạn yêu cầu, hãy bỏ qua email này.</p>`),
      });
    }
    return { message: `Nếu email đã đăng ký, mã đăng nhập 6 số đã được gửi tới hộp thư (hạn ${LOGIN_CODE_TTL_MINUTES} phút).` };
  }

  async loginWithCode(email: string, code: string) {
    const fail = () => new AppException(ErrorCode.INVALID_TOKEN, 'Mã không đúng hoặc đã hết hạn', HttpStatus.UNAUTHORIZED);
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) throw fail();
    const rec = await this.prisma.loginCode.findFirst({ where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { id: 'desc' } });
    if (!rec || rec.attempts >= LOGIN_CODE_MAX_ATTEMPTS) throw fail();
    if (rec.codeHash !== sha256(`${user.id}:${code}`)) {
      await this.prisma.loginCode.update({ where: { id: rec.id }, data: { attempts: { increment: 1 } } });
      throw fail();
    }
    await this.prisma.loginCode.update({ where: { id: rec.id }, data: { usedAt: new Date() } });
    if (user.isLocked) throw new AppException(ErrorCode.ACCOUNT_LOCKED, 'Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.', HttpStatus.FORBIDDEN);
    return this.issueToken(user);
  }

  async me(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('tài khoản');
    return this.toPublic(user);
  }

  // ---------- F02 quên mật khẩu ----------

  /** Luôn trả về cùng một thông báo, không tiết lộ email có tồn tại hay không. */
  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (user && !user.isLocked) {
      const token = randomBytes(32).toString('hex');
      await this.prisma.passwordReset.create({
        data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + RESET_TTL_MINUTES * 60_000) },
      });
      const link = `${this.frontendUrl}/dat-lai-mat-khau?token=${token}`;
      await this.mail.send({
        to: user.email,
        subject: 'Đặt lại mật khẩu',
        html: mailLayout(
          'Đặt lại mật khẩu',
          `<p>Xin chào ${user.fullName},</p><p>Bấm vào nút dưới đây để đặt mật khẩu mới. Đường dẫn chỉ dùng được 1 lần trong ${RESET_TTL_MINUTES} phút.</p>
<p><a href="${link}" style="display:inline-block;background:#0b7a5e;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Đặt lại mật khẩu</a></p>
<p style="color:#5f6f6c">Nếu bạn không yêu cầu, hãy bỏ qua email này.</p>`,
        ),
      });
    }
    return { message: 'Nếu email đã đăng ký, bạn sẽ nhận được hướng dẫn đặt lại mật khẩu.' };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const rec = await this.prisma.passwordReset.findUnique({ where: { tokenHash: sha256(dto.token) } });
    if (!rec || rec.usedAt || rec.expiresAt <= new Date()) {
      throw new AppException(ErrorCode.INVALID_TOKEN, 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn');
    }
    const passwordHash = await bcrypt.hash(dto.password, 10);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: rec.userId }, data: { passwordHash } }),
      this.prisma.passwordReset.update({ where: { id: rec.id }, data: { usedAt: new Date() } }),
    ]);
    return { message: 'Đã đặt mật khẩu mới. Bạn có thể đăng nhập.' };
  }

  // ---------- F03 hồ sơ, đổi mật khẩu ----------

  async updateProfile(userId: number, dto: UpdateProfileDto) {
    const user = await this.prisma.user.update({ where: { id: userId }, data: dto });
    return this.toPublic(user);
  }

  async changePassword(userId: number, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('tài khoản');
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new AppException(ErrorCode.WRONG_PASSWORD, 'Mật khẩu hiện tại không đúng');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(dto.newPassword, 10) } });
    return { message: 'Đã đổi mật khẩu' };
  }

  // ---------- F04 hành khách thường đi ----------

  listPassengers(userId: number) {
    return this.prisma.savedPassenger.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  }

  async addPassenger(userId: number, dto: SavedPassengerDto) {
    if ((await this.prisma.savedPassenger.count({ where: { userId } })) >= 10) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Tối đa 10 hành khách thường đi');
    }
    return this.prisma.savedPassenger.create({ data: { ...dto, userId } });
  }

  async updatePassenger(userId: number, id: number, dto: SavedPassengerDto) {
    await this.ownPassenger(userId, id);
    return this.prisma.savedPassenger.update({ where: { id }, data: dto });
  }

  async removePassenger(userId: number, id: number) {
    await this.ownPassenger(userId, id);
    await this.prisma.savedPassenger.delete({ where: { id } });
    return { id };
  }

  private async ownPassenger(userId: number, id: number) {
    const p = await this.prisma.savedPassenger.findUnique({ where: { id } });
    if (!p || p.userId !== userId) throw notFound('hành khách');
  }

  private async issueToken(user: User) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email, role: user.role });
    return { accessToken, user: this.toPublic(user) };
  }

  private toPublic(user: User) {
    return { id: user.id, fullName: user.fullName, email: user.email, phone: user.phone, role: user.role };
  }
}
