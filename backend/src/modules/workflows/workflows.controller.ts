import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { WorkflowsService } from './workflows.service';
import { CurrentUser, RequireStepUp } from '../../common/decorators';
import { WORKFLOW_DEFINITIONS } from './policy';

class TriggerWorkflowDto {
  @IsString()
  @IsNotEmpty()
  type!: string;
}

class TaskNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

class TaskRejectDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

@ApiTags('Workflows & Policy')
@ApiBearerAuth()
@Controller('api/v1')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get('estates/:estateId/policy')
  @ApiOperation({ summary: 'Active estate policy (typed rule set) and its version history' })
  getPolicy(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.workflows.getPolicy(userId, estateId);
  }

  @Put('estates/:estateId/policy')
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiBody({ schema: { example: { requiredWitnesses: 2, gracePeriodDays: 30, approval: { quorum: 3, threshold: 2 } } } })
  @ApiOperation({ summary: 'Publish a new policy version (testator, step-up required). Returns before/after for every changed rule.' })
  updatePolicy(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() patch: Record<string, unknown>) {
    return this.workflows.updatePolicy(userId, estateId, patch);
  }

  @Get('workflow-definitions')
  @ApiOperation({ summary: 'The data-driven workflow definitions known to the engine' })
  definitions() {
    return Object.entries(WORKFLOW_DEFINITIONS).map(([type, d]) => ({ type, title: d.title, manual: d.manual, startRoles: d.startRoles, tasks: d.tasks.map((t) => ({ type: t.type, title: t.title, role: t.role })) }));
  }

  @Post('estates/:estateId/workflow/trigger')
  @ApiOperation({ summary: 'Start a manually-triggerable workflow for an estate' })
  trigger(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() dto: TriggerWorkflowDto) {
    return this.workflows.trigger(userId, estateId, dto.type);
  }

  @Get('estates/:estateId/workflows')
  @ApiOperation({ summary: 'Workflow instances of an estate with their tasks' })
  list(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.workflows.listForEstate(userId, estateId);
  }

  @Get('workflows/:workflowId')
  @ApiOperation({ summary: 'One workflow instance and its tasks' })
  get(@CurrentUser('id') userId: string, @Param('workflowId') workflowId: string) {
    return this.workflows.get(userId, workflowId);
  }

  @Get('tasks')
  @ApiOperation({ summary: 'Open tasks the caller can act on (cursor paginated)' })
  myTasks(@CurrentUser('id') userId: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('estateId') estateId?: string) {
    return this.workflows.myTasks(userId, { limit: limit ? Number(limit) : undefined, cursor, estateId });
  }

  @Post('tasks/:taskId/approve')
  @HttpCode(200)
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'Approve a task. A task can be decided exactly once.' })
  approve(@CurrentUser('id') userId: string, @Param('taskId') taskId: string, @Body() dto: TaskNoteDto, @Headers('idempotency-key') key?: string) {
    return this.workflows.approveTask(userId, taskId, dto.note, key);
  }

  @Post('tasks/:taskId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject a task with a reason' })
  reject(@CurrentUser('id') userId: string, @Param('taskId') taskId: string, @Body() dto: TaskRejectDto) {
    return this.workflows.rejectTask(userId, taskId, dto.reason);
  }
}
