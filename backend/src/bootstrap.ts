import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';
import { JsonLogger, requestMiddleware } from './common/observability';
import { config } from './config/configuration';

/** Builds the fully configured HTTP application (shared by main.ts and the API tests). */
export async function createApp(): Promise<INestApplication> {
  const logger = new JsonLogger();
  // rawBody keeps the exact bytes for webhook signature verification.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger, rawBody: true });

  app.set('trust proxy', 1); // behind the nginx reverse proxy
  app.disable('x-powered-by');
  app.use(requestMiddleware(logger));
  app.enableCors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((o) => o.trim()),
    methods: 'GET,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders: 'Content-Type,Authorization,x-step-up-token,idempotency-key,x-correlation-id,traceparent',
    exposedHeaders: 'x-correlation-id,Content-Disposition,X-Document-SHA256,Retry-After',
    // Bearer tokens only, no cookies: nothing for a cross-site request to ride on (no CSRF surface).
    credentials: false,
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useGlobalFilters(new GlobalHttpExceptionFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();

  const swagger = new DocumentBuilder()
    .setTitle('DecentraWill API')
    .setDescription(
      [
        'Secure digital trust, verification, asset-management, governance and inheritance-coordination layer around the traditional legal will.',
        '',
        '**Conventions**',
        '- All routes are under `/api/v1` and require `Authorization: Bearer <accessToken>` unless marked public.',
        '- Sensitive commands need `x-step-up-token` (from `POST /auth/step-up`) and/or `Idempotency-Key`.',
        '- Errors: `{ statusCode, code, message, correlationId, details }`. Codes are listed in docs/api.md.',
        '- Lists are cursor paginated: `?limit=&cursor=` -> `{ items, nextCursor }`.',
        '',
        '**Typical flow**: register -> verify email -> KYC -> create estate -> create will -> invite participants -> submit for verification -> attest -> upload legal document -> step-up -> finalize -> blockchain proof -> proof-of-life -> activation -> evidence -> grace -> vote -> release -> transfer cases -> close.',
      ].join('\n'),
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swagger));
  return app;
}
