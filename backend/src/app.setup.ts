import { ArgumentMetadata, BadRequestException, INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';

/** Cấu hình HTTP dùng chung cho server thật (main.ts) và kiểm thử tích hợp (test/) */
export function configureApp(app: INestApplication) {
  // Header bảo mật (CSP, HSTS, X-Frame-Options, nosniff…), đồng thời tắt X-Powered-By.
  // Bỏ upgrade-insecure-requests để Swagger vẫn mở được qua http khi phát triển.
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  app.setGlobalPrefix('api');
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(',').map((s) => s.trim()) ?? true });
  app.useGlobalPipes(new BodyValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
}

/**
 * ValidationPipe để lọt body là mảng (vd PATCH /auth/me với body []): class-validator kiểm tra từng phần tử
 * nên không báo lỗi, rồi mảng đi thẳng vào Prisma → 500. Body khai báo là một DTO thì phải là object.
 */
class BodyValidationPipe extends ValidationPipe {
  async transform(value: unknown, metadata: ArgumentMetadata) {
    if (metadata.type === 'body' && metadata.metatype && metadata.metatype !== Array && Array.isArray(value)) {
      throw new BadRequestException('Dữ liệu gửi lên phải là một đối tượng JSON');
    }
    return super.transform(value, metadata);
  }
}
