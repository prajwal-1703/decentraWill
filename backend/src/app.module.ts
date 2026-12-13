import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { JobsModule } from './jobs/jobs.module';
import { WorkerModule } from './jobs/worker.module';
import { NotificationModule } from './modules/notifications/notification.module';
import { BlockchainModule } from './modules/blockchain/blockchain.module';
import { WorkflowsModule } from './modules/workflows/workflows.module';
import { AuthModule } from './modules/auth/auth.module';
import { IdentityModule } from './modules/identity/identity.module';
import { EstatesModule } from './modules/estates/estates.module';
import { WillsModule } from './modules/wills/wills.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { AttestationsModule } from './modules/attestations/attestations.module';
import { GovernanceModule } from './modules/governance/governance.module';
import { AssetsModule } from './modules/assets/assets.module';
import { ProofOfLifeModule } from './modules/proof-of-life/proof-of-life.module';
import { InheritanceModule } from './modules/inheritance/inheritance.module';
import { AdminModule } from './modules/admin/admin.module';
import { SearchModule } from './modules/search/search.module';
import { JwtAuthGuard, RateLimitGuard } from './common/guards';

@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    JobsModule,
    NotificationModule,
    BlockchainModule,
    WorkflowsModule,
    AuthModule,
    IdentityModule,
    EstatesModule,
    WillsModule,
    DocumentsModule,
    AttestationsModule,
    GovernanceModule,
    AssetsModule,
    ProofOfLifeModule,
    InheritanceModule,
    AdminModule,
    SearchModule,
    WorkerModule,
  ],
  providers: [
    // Order matters: throttle first, then authenticate. Every route is
    // authenticated unless it is explicitly marked @Public().
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
