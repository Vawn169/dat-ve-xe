import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthUser, IS_PUBLIC_KEY } from '../decorators/auth.decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { AppException, ErrorCode } from '../errors';

interface JwtPayload {
  sub: number;
  email: string;
  role: AuthUser['role'];
  /** Phiên bản token, so với users.token_version */
  ver?: number;
}

/**
 * Guard toàn cục: mọi route đều cần đăng nhập, trừ route có @Public().
 * Token chỉ cho biết là ai; quyền và trạng thái khóa luôn đọc từ database, nên khóa hay đổi quyền có tác dụng ngay.
 * Route @Public() vẫn đọc token nếu có (ví dụ sơ đồ ghế cần biết ghế nào "của tôi").
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: AuthUser }>();
    const header = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (token) {
      const payload = await this.jwt.verifyAsync<JwtPayload>(token).catch(() => null);
      const user = payload
        ? await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true, email: true, role: true, isLocked: true, tokenVersion: true } })
        : null;
      if (user && !user.isLocked && user.tokenVersion === (payload?.ver ?? 0)) {
        req.user = { id: user.id, email: user.email, role: user.role };
        return true;
      }
      if (!isPublic) throw new AppException(ErrorCode.UNAUTHORIZED, 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn', HttpStatus.UNAUTHORIZED);
      return true;
    }
    if (isPublic) return true;
    throw new AppException(ErrorCode.UNAUTHORIZED, 'Vui lòng đăng nhập', HttpStatus.UNAUTHORIZED);
  }
}
