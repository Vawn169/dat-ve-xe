import { INestApplication, ValidationPipe } from '@nestjs/common';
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
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
}
