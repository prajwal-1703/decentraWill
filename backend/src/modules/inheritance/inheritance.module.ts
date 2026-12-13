import { Global, Module } from '@nestjs/common';
import { InheritanceService } from './inheritance.service';
import { InheritanceController } from './inheritance.controller';

@Global()
@Module({
  controllers: [InheritanceController],
  providers: [InheritanceService],
  exports: [InheritanceService],
})
export class InheritanceModule {}
