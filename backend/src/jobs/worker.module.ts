import { Module } from '@nestjs/common';
import { WorkerService } from './worker.service';
import { IdentityModule } from '../modules/identity/identity.module';

@Module({
  imports: [IdentityModule],
  providers: [WorkerService],
  exports: [WorkerService],
})
export class WorkerModule {}
