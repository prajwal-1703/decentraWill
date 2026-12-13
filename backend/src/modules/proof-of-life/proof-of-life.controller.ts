import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProofOfLifeService } from './proof-of-life.service';
import { CurrentUser } from '../../common/decorators';

@ApiTags('Proof of Life')
@ApiBearerAuth()
@Controller('api/v1/estates/:estateId/proof-of-life')
export class ProofOfLifeController {
  constructor(private readonly pol: ProofOfLifeService) {}

  @Get()
  @ApiOperation({ summary: 'Proof-of-life status and check history' })
  status(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.pol.getStatus(userId, estateId);
  }

  @Post('respond')
  @HttpCode(200)
  @ApiOperation({ summary: 'Testator check-in: confirms activity and resets the cycle' })
  respond(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.pol.respond(userId, estateId);
  }
}
