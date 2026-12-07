import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { BookingStatus, Prisma, RefundStatus, Role, User } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomInt } from 'crypto';
import { AppException, ErrorCode, notFound } from '../common/errors';
import { escapeHtml } from '../common/html';
import { MailService, mailLayout } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ChangePasswordDto, DeleteAccountDto, LoginDto, RegisterDto, ResetPasswordDto, SavedPassengerDto, UpdateProfileDto } from './dto/auth.dto';

const RESET_TTL_MINUTES = 30;
const LOGIN_CODE_TTL_MINUTES = 10;
const LOGIN_CODE_MAX_ATTEMPTS = 5;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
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
    const t = (await r.json().catch(() => ({}))) as { aud?: string; iss?: string; sub?: string; email?: string; email_verified?: string | boolean; hd?: string; name?: string; exp?: string };
    const verified = t.email_verified === true || t.email_verified === 'true';
    const issuerOk = t.iss === 'accounts.google.com' || t.iss === 'https://accounts.google.com';
    if (!r.ok || !issuerOk || t.aud !== clientId || !t.sub || !t.email || !verified || Number(t.exp ?? 0) * 1000 < Date.now()) {
      throw new AppException(ErrorCode.INVALID_CREDENTIALS, 'Không xác minh được tài khoản Google', HttpStatus.UNAUTHORIZED);
    }
    // Google chỉ chắc chắn người dùng đang sở hữu email khi đó là Gmail hoặc email Google Workspace (có hd).
    // Email hãng khác gắn vào tài khoản Google có thể đã đổi chủ, không đủ để chiếm quyền một tài khoản có sẵn.
    const ownsEmail = /@(gmail|googlemail)\.com$/i.test(t.email) || !!t.hd;
    return this.socialLogin('google', t.sub, t.email, t.name ?? t.email.split('@')[0], ownsEmail);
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
    // Facebook không cam kết email đã được xác minh: không dùng để vào tài khoản có sẵn
    return this.socialLogin('facebook', dbg.data.user_id, me.email, me.name ?? me.email.split('@')[0], false);
  }

  /**
   * Tìm theo id Google/Facebook. Chưa liên kết mà email đã có tài khoản:
   *  - chắc chắn là chủ email (ownsEmail): liên kết, kèm bước claimEmail để loại người đăng ký trước bằng email này;
   *  - không chắc: từ chối, yêu cầu đăng nhập bằng cách khác.
   */
  private async socialLogin(provider: 'google' | 'facebook', providerId: string, email: string, fullName: string, ownsEmail: boolean) {
    const key = provider === 'google' ? 'googleId' : 'facebookId';
    const mail = email.toLowerCase();
    const linked = await this.prisma.user.findFirst({ where: { [key]: providerId } });
    if (linked) {
      this.assertNotLocked(linked);
      return this.issueToken(linked);
    }

    const existing = await this.prisma.user.findUnique({ where: { email: mail } });
    if (!existing) {
      // Tài khoản mới chưa có mật khẩu: đặt mật khẩu ngẫu nhiên, muốn dùng mật khẩu thì vào "Quên mật khẩu"
      const user = await this.prisma.user.create({
        data: { fullName, email: mail, phone: '', passwordHash: await this.randomPasswordHash(), emailVerifiedAt: ownsEmail ? new Date() : null, [key]: providerId },
      });
      return this.issueToken(user);
    }

    this.assertNotLocked(existing);
    if (!ownsEmail || existing[key]) {
      throw new AppException(ErrorCode.CONFLICT, 'Email này đã có tài khoản. Vui lòng đăng nhập bằng mật khẩu hoặc mã gửi qua email.', HttpStatus.CONFLICT);
    }
    const { user, passwordCleared } = await this.claimEmail(existing);
    const updated = await this.prisma.user.update({ where: { id: user.id }, data: { [key]: providerId } });
    return this.issueToken(updated, passwordCleared);
  }

  /**
   * Gọi khi người đăng nhập vừa chứng minh được mình là chủ email.
   * Tài khoản chưa từng xác minh email có thể do kẻ khác đăng ký trước để chờ chủ thật vào: lần xác minh đầu tiên
   * hủy mật khẩu cũ, mọi phiên đăng nhập và liên kết Google/Facebook cũ. Các lần sau không đổi gì.
   */
  private async claimEmail(user: User): Promise<{ user: User; passwordCleared: boolean }> {
    if (user.emailVerifiedAt) return { user, passwordCleared: false };
    const r = await this.prisma.user.updateMany({
      where: { id: user.id, emailVerifiedAt: null },
      data: {
        emailVerifiedAt: new Date(),
        passwordHash: await this.randomPasswordHash(),
        tokenVersion: { increment: 1 },
        googleId: null,
        facebookId: null,
      },
    });
    return { user: await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } }), passwordCleared: r.count === 1 };
  }

  private randomPasswordHash() {
    return bcrypt.hash(randomBytes(24).toString('hex'), 10);
  }

  private assertNotLocked(user: User) {
    if (user.isLocked) throw new AppException(ErrorCode.ACCOUNT_LOCKED, 'Tài khoản đã bị khóa. Vui lòng liên hệ hỗ trợ.', HttpStatus.FORBIDDEN);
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
        html: mailLayout('Mã đăng nhập', `<p>Xin chào ${escapeHtml(user.fullName)},</p><p>Mã đăng nhập của bạn là:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>Mã dùng được 1 lần trong ${LOGIN_CODE_TTL_MINUTES} phút. Nếu không phải bạn yêu cầu, hãy bỏ qua email này.</p>`),
      });
    }
    return { message: `Nếu email đã đăng ký, mã đăng nhập 6 số đã được gửi tới hộp thư (hạn ${LOGIN_CODE_TTL_MINUTES} phút).` };
  }

  async loginWithCode(email: string, code: string) {
    const fail = () => new AppException(ErrorCode.INVALID_TOKEN, 'Mã không đúng hoặc đã hết hạn', HttpStatus.UNAUTHORIZED);
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) throw fail();
    const rec = await this.prisma.loginCode.findFirst({ where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { id: 'desc' } });
    if (!rec) throw fail();
    // Trừ lượt thử TRƯỚC khi so mã, trong một câu lệnh: gửi nhiều mã cùng lúc cũng chỉ được thử tối đa số lần cho phép
    const attempt = await this.prisma.loginCode.updateMany({
      where: { id: rec.id, usedAt: null, attempts: { lt: LOGIN_CODE_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (!attempt.count || rec.codeHash !== sha256(`${user.id}:${code}`)) throw fail();
    const used = await this.prisma.loginCode.updateMany({ where: { id: rec.id, usedAt: null }, data: { usedAt: new Date() } });
    if (!used.count) throw fail();
    this.assertNotLocked(user);
    const claimed = await this.claimEmail(user);
    return this.issueToken(claimed.user, claimed.passwordCleared);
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
          `<p>Xin chào ${escapeHtml(user.fullName)},</p><p>Bấm vào nút dưới đây để đặt mật khẩu mới. Đường dẫn chỉ dùng được 1 lần trong ${RESET_TTL_MINUTES} phút.</p>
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
    await this.prisma.$transaction(async (tx) => {
      const used = await tx.passwordReset.updateMany({ where: { id: rec.id, usedAt: null }, data: { usedAt: new Date() } });
      if (!used.count) throw new AppException(ErrorCode.INVALID_TOKEN, 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn');
      // Mở được đường dẫn trong email nghĩa là chủ email. Lần xác minh đầu tiên thì gỡ liên kết cũ (xem claimEmail).
      const first = await tx.user.updateMany({ where: { id: rec.userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date(), googleId: null, facebookId: null } });
      if (first.count) this.logger.log(`Tài khoản #${rec.userId} xác minh email qua đặt lại mật khẩu`);
      await tx.user.update({ where: { id: rec.userId }, data: { passwordHash, tokenVersion: { increment: 1 } } });
    });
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
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(dto.newPassword, 10), tokenVersion: { increment: 1 } },
    });
    // Các thiết bị khác bị đăng xuất; thiết bị đang dùng nhận token mới để không bị văng ra
    return { message: 'Đã đổi mật khẩu', ...(await this.issueToken(updated)) };
  }

  /**
   * Khách tự xóa tài khoản. Không xóa hẳn dòng users vì đơn, đánh giá, nhật ký còn trỏ tới (cần cho đối soát doanh thu):
   * thay vào đó xóa/ẩn danh mọi thông tin cá nhân, khóa và hủy mọi token đã cấp.
   * Còn vé sắp đi, đơn chờ thanh toán hoặc tiền chưa hoàn xong thì chưa cho xóa (khách sẽ mất cách nhận vé / nhận tiền).
   */
  async deleteAccount(userId: number, dto: DeleteAccountDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw notFound('tài khoản');
    if (user.role !== Role.CUSTOMER) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Tài khoản nhân viên/quản trị do quản trị viên khóa, không tự xóa', HttpStatus.FORBIDDEN);
    }
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new AppException(ErrorCode.WRONG_PASSWORD, 'Mật khẩu không đúng');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Khóa dòng tài khoản: tránh xóa xen giữa lúc đang đặt vé
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const active = await tx.booking.findMany({
        where: {
          userId,
          OR: [
            { status: BookingStatus.PAID, trip: { arriveAt: { gt: now } } },
            { status: BookingStatus.PENDING_PAYMENT, expiresAt: { gt: now } },
            { status: BookingStatus.NEEDS_REFUND },
            { refunds: { some: { status: { in: [RefundStatus.PENDING, RefundStatus.MANUAL, RefundStatus.FAILED] } } } },
          ],
        },
        select: { code: true },
        take: 5,
      });
      if (active.length) {
        throw new AppException(
          ErrorCode.CONFLICT,
          `Bạn còn vé chưa đi, đơn chờ thanh toán hoặc tiền đang chờ hoàn (${active.map((b) => b.code).join(', ')}). Hãy hủy hoặc đợi xong rồi xóa tài khoản.`,
          HttpStatus.CONFLICT,
          { bookings: active.map((b) => b.code) },
        );
      }
      await tx.user.update({
        where: { id: userId },
        data: {
          fullName: 'Tài khoản đã xóa',
          email: `deleted-${userId}@deleted.invalid`,
          phone: '',
          passwordHash: await bcrypt.hash(randomBytes(32).toString('hex'), 4),
          googleId: null,
          facebookId: null,
          emailVerifiedAt: null,
          isLocked: true,
          deletedAt: now,
          tokenVersion: { increment: 1 },
        },
      });
      await tx.savedPassenger.deleteMany({ where: { userId } });
      await tx.passwordReset.deleteMany({ where: { userId } });
      await tx.loginCode.deleteMany({ where: { userId } });
      await tx.chatSession.deleteMany({ where: { userId } });
      await tx.supportRequest.updateMany({ where: { userId }, data: { contactPhone: null } });
      // Đơn cũ giữ số tiền, chuyến, ghế (đối soát); bỏ tên, SĐT, email người liên hệ và tên hành khách
      await tx.booking.updateMany({ where: { userId }, data: { contactName: 'Khách đã xóa tài khoản', contactPhone: '', contactEmail: '' } });
      await tx.bookingItem.updateMany({ where: { booking: { userId } }, data: { passengerName: null } });
    });
    return { message: 'Đã xóa tài khoản' };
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

  private async issueToken(user: User, passwordCleared = false) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email, role: user.role, ver: user.tokenVersion });
    return { accessToken, user: this.toPublic(user), ...(passwordCleared ? { passwordCleared: true } : {}) };
  }

  private toPublic(user: User) {
    return { id: user.id, fullName: user.fullName, email: user.email, phone: user.phone, role: user.role };
  }
}
