import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { CryptoService } from '../../common/crypto.service';
import { AccessService } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';

/** Cross-cutting providers every domain module needs. */
@Global()
@Module({
  providers: [AuditService, CryptoService, AccessService, IdempotencyService],
  exports: [AuditService, CryptoService, AccessService, IdempotencyService],
})
export class AuditModule {}
