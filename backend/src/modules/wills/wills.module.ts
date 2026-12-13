import { Global, Module } from '@nestjs/common';
import { WillsService } from './wills.service';
import { WillsController } from './wills.controller';

@Global()
@Module({
  controllers: [WillsController],
  providers: [WillsService],
  exports: [WillsService],
})
export class WillsModule {}
