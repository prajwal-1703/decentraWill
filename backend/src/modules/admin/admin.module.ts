import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController, EstateAuditController, HealthController } from './admin.controller';
import { IdentityModule } from '../identity/identity.module';

@Module({
  imports: [IdentityModule],
  controllers: [HealthController, EstateAuditController, AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
