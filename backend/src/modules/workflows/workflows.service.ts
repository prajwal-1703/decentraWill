import { Injectable } from '@nestjs/common';
import { Prisma, RoleType, TaskStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService, Db } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';
import { NotificationService } from '../notifications/notification.service';
import { ConflictException, DomainException, ForbiddenException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { DEFAULT_POLICY, EstatePolicy, WORKFLOW_DEFINITIONS, parsePolicy } from './policy';

const OPEN_TASK: TaskStatus[] = ['PENDING', 'IN_PROGRESS'];
/** Tasks that are completed by a domain action, never by a bare "approve". */
const ATTESTATION_TASKS = ['ADVOCATE_REVIEW', 'WITNESS_ATTESTATION'];

@Injectable()
export class WorkflowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly idempotency: IdempotencyService,
    private readonly notifications: NotificationService,
  ) {}

  // ───────────────────────── Policy ─────────────────────────

  /** The estate's active policy version (defaults are filled for older versions). */
  async activePolicy(estateId: string, db: Db = this.prisma): Promise<{ version: number; rules: EstatePolicy }> {
    const row = await db.workflowPolicy.findFirst({ where: { estateId, isActive: true } });
    return row ? { version: row.version, rules: parsePolicy(row.rules) } : { version: 0, rules: DEFAULT_POLICY };
  }

  async getPolicy(userId: string, estateId: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view the estate policy');
    const policy = await this.activePolicy(estateId);
    const history = await this.prisma.workflowPolicy.findMany({
      where: { estateId },
      orderBy: { version: 'desc' },
      take: 20,
      select: { version: true, isActive: true, createdBy: true, createdAt: true },
    });
    return { ...policy, history };
  }

  /**
   * Policies are immutable versions: an update writes version N+1 and
   * deactivates N in one transaction. The partial unique index guarantees a
   * single active version even under concurrent updates. Step-up is enforced
   * by the controller.
   */
  async updatePolicy(userId: string, estateId: string, patch: unknown) {
    await this.access.require(userId, estateId, ['TESTATOR'], 'change the estate policy');
    if (await this.access.inSettlement(estateId)) {
      throw new ConflictException('WORKFLOW_INVALID_STATE', 'The policy cannot be changed once the estate is in settlement');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Estate" WHERE "id" = ${estateId} FOR UPDATE`;
        const current = await this.activePolicy(estateId, tx);
        const rules = parsePolicy(patch, current.rules);
        const changes = diff(current.rules, rules);
        if (Object.keys(changes).length === 0) return { version: current.version, rules, changes };

        await tx.workflowPolicy.updateMany({ where: { estateId, isActive: true }, data: { isActive: false } });
        const created = await tx.workflowPolicy.create({ data: { estateId, version: current.version + 1, rules: rules as unknown as Prisma.InputJsonValue, createdBy: userId } });
        // Keep the proof-of-life cadence in step with the policy.
        await tx.proofOfLifeCycle.updateMany({ where: { estateId }, data: { intervalDays: rules.proofOfLifeDays } });
        await this.audit.log({ actorId: userId, estateId, eventType: 'POLICY_UPDATED', resourceType: 'POLICY', resourceId: created.id, metadata: { version: created.version, changes } }, tx);
        return { version: created.version, rules, changes };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('STALE_VERSION', 'The policy was changed by someone else; reload and retry');
      throw err;
    }
  }

  // ───────────────────────── Workflow instances ─────────────────────────

  /** Instantiates a workflow from its data definition inside the caller's transaction. */
  async start(tx: Prisma.TransactionClient, estateId: string, type: string, startedBy: string, ref?: { type: string; id: string }) {
    const definition = WORKFLOW_DEFINITIONS[type];
    if (!definition) throw new DomainException('WORKFLOW_UNKNOWN', `Unknown workflow type ${type}`);
    const { rules } = await this.activePolicy(estateId, tx);
    const tasks = definition.tasks.flatMap((t) =>
      Array.from({ length: t.count ? t.count(rules) : 1 }, () => ({ title: t.title, type: t.type, assignedRole: t.role })),
    );
    const instance = await tx.workflowInstance.create({
      data: { estateId, type, state: tasks.length ? 'ACTIVE' : 'COMPLETED', endedAt: tasks.length ? null : new Date(), refType: ref?.type, refId: ref?.id, startedBy, tasks: { create: tasks } },
      include: { tasks: true },
    });
    for (const role of new Set(tasks.map((t) => t.assignedRole))) {
      await this.notifications.notifyRoles(tx, estateId, [role], {
        type: 'WORKFLOW_TASK',
        category: role === 'WITNESS' ? 'WITNESS' : 'VERIFICATION',
        subject: 'You have a new task',
        message: `A task in the "${definition.title}" workflow is waiting for you.`,
        linkPath: `/${role.toLowerCase()}`,
        dedupeKey: `workflow:${instance.id}:${role}`,
      });
    }
    await this.audit.log({ actorId: startedBy, estateId, eventType: 'WORKFLOW_STARTED', resourceType: 'WORKFLOW', resourceId: instance.id, metadata: { type, tasks: tasks.length } }, tx);
    return instance;
  }

  async trigger(userId: string, estateId: string, type: string) {
    const definition = WORKFLOW_DEFINITIONS[type];
    if (!definition?.manual) {
      throw new DomainException('WORKFLOW_UNKNOWN', `Workflow type must be one of: ${Object.keys(WORKFLOW_DEFINITIONS).filter((k) => WORKFLOW_DEFINITIONS[k].manual).join(', ')}`);
    }
    await this.access.require(userId, estateId, definition.startRoles, 'start this workflow');
    return this.prisma.$transaction((tx) => this.start(tx, estateId, type, userId));
  }

  /** Cancels the open workflow attached to a business object (e.g. an edited draft). */
  async cancelFor(tx: Prisma.TransactionClient, refType: string, refId: string) {
    const open = await tx.workflowInstance.findMany({ where: { refType, refId, state: 'ACTIVE' }, select: { id: true } });
    if (!open.length) return;
    const ids = open.map((o) => o.id);
    await tx.workflowTask.updateMany({ where: { workflowInstanceId: { in: ids }, status: { in: OPEN_TASK } }, data: { status: 'CANCELLED', completedAt: new Date() } });
    await tx.workflowInstance.updateMany({ where: { id: { in: ids } }, data: { state: 'CANCELLED', endedAt: new Date() } });
  }

  async get(userId: string, workflowId: string) {
    const instance = await this.prisma.workflowInstance.findUnique({ where: { id: workflowId }, include: { tasks: { orderBy: { createdAt: 'asc' } } } });
    if (!instance) throw new NotFoundException('Workflow not found');
    await this.access.require(userId, instance.estateId, [...MANAGERS, 'EXECUTOR'], 'view this workflow');
    return instance;
  }

  async listForEstate(userId: string, estateId: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view estate workflows');
    return this.prisma.workflowInstance.findMany({ where: { estateId }, orderBy: { startedAt: 'desc' }, take: 50, include: { tasks: { orderBy: { createdAt: 'asc' } } } });
  }

  /** Open tasks the caller can act on across all their estates (cursor paginated). */
  async myTasks(userId: string, opts: { limit?: number; cursor?: string; estateId?: string }) {
    const memberships = await this.prisma.estateMembership.findMany({ where: { userId, status: 'ACTIVE', ...(opts.estateId ? { estateId: opts.estateId } : {}) }, select: { estateId: true, role: true } });
    if (!memberships.length) return { items: [], nextCursor: null };
    const take = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const rows = await this.prisma.workflowTask.findMany({
      where: {
        status: { in: OPEN_TASK },
        OR: memberships.map((m) => ({ assignedRole: m.role, workflowInstance: { estateId: m.estateId }, OR: [{ assignedUserId: null }, { assignedUserId: userId }] })),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      include: { workflowInstance: { select: { id: true, estateId: true, type: true, refType: true, refId: true, estate: { select: { name: true } } } } },
    });
    const items = rows.slice(0, take);
    return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  // ───────────────────────── Task transitions ─────────────────────────

  approveTask(userId: string, taskId: string, note: string | undefined, idempotencyKey: string | undefined) {
    return this.idempotency.run(idempotencyKey, 'TASK_APPROVE', userId, { taskId, note }, () => this.decide(userId, taskId, 'APPROVED', note));
  }

  rejectTask(userId: string, taskId: string, reason: string) {
    if (!reason?.trim()) throw new DomainException('VALIDATION_FAILED', 'A reason is required to reject a task');
    return this.decide(userId, taskId, 'REJECTED', reason);
  }

  private async decide(userId: string, taskId: string, decision: 'APPROVED' | 'REJECTED', note?: string) {
    const task = await this.prisma.workflowTask.findUnique({ where: { id: taskId }, include: { workflowInstance: true } });
    if (!task) throw new NotFoundException('Task not found');
    const estateId = task.workflowInstance.estateId;

    const roles = await this.access.require(userId, estateId, task.assignedRole ? [task.assignedRole] : undefined, 'act on this task');
    if (task.assignedUserId && task.assignedUserId !== userId) {
      await this.access.denied(userId, estateId, 'act on a task assigned to another participant');
      throw new ForbiddenException('ACCESS_DENIED', 'This task is assigned to another participant');
    }
    if (decision === 'APPROVED' && ATTESTATION_TASKS.includes(task.type)) {
      throw new ConflictException('WORKFLOW_INVALID_STATE', 'This task is completed by submitting an attestation for the will version');
    }

    return this.prisma.$transaction(async (tx) => {
      // State guard in the UPDATE itself: a second approval matches zero rows.
      const claimed = await tx.workflowTask.updateMany({
        where: { id: taskId, status: { in: OPEN_TASK } },
        data: { status: decision, decidedBy: userId, completedAt: new Date(), actionDetails: { note: note ?? null, role: roles[0] } },
      });
      if (claimed.count === 0) {
        throw new ConflictException('WORKFLOW_INVALID_STATE', `Task is already ${task.status.toLowerCase()} and cannot be decided again`);
      }
      await this.settleInstance(tx, task.workflowInstanceId);
      await this.audit.log({ actorId: userId, estateId, eventType: decision === 'APPROVED' ? 'TASK_APPROVED' : 'TASK_REJECTED', resourceType: 'TASK', resourceId: taskId, metadata: { taskType: task.type, workflowId: task.workflowInstanceId } }, tx);
      return tx.workflowTask.findUniqueOrThrow({ where: { id: taskId } });
    });
  }

  /**
   * Marks one open task of `type` done on behalf of a domain action (an
   * attestation). No-op when the workflow has no such open task.
   */
  async completeTaskFor(tx: Prisma.TransactionClient, refType: string, refId: string, type: string, userId: string, decision: 'APPROVED' | 'REJECTED') {
    const task = await tx.workflowTask.findFirst({
      where: { type, status: { in: OPEN_TASK }, workflowInstance: { refType, refId, state: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
    });
    if (!task) return;
    const claimed = await tx.workflowTask.updateMany({ where: { id: task.id, status: { in: OPEN_TASK } }, data: { status: decision, decidedBy: userId, completedAt: new Date() } });
    if (claimed.count === 1) await this.settleInstance(tx, task.workflowInstanceId);
  }

  private async settleInstance(tx: Prisma.TransactionClient, instanceId: string) {
    const tasks = await tx.workflowTask.findMany({ where: { workflowInstanceId: instanceId }, select: { status: true } });
    if (tasks.some((t) => t.status === 'REJECTED')) {
      await tx.workflowTask.updateMany({ where: { workflowInstanceId: instanceId, status: { in: OPEN_TASK } }, data: { status: 'CANCELLED', completedAt: new Date() } });
      await tx.workflowInstance.update({ where: { id: instanceId }, data: { state: 'REJECTED', endedAt: new Date() } });
    } else if (tasks.every((t) => t.status === 'APPROVED')) {
      await tx.workflowInstance.update({ where: { id: instanceId }, data: { state: 'COMPLETED', endedAt: new Date() } });
    }
  }
}

/** Flat before/after map of the keys that changed. */
function diff(before: EstatePolicy, after: EstatePolicy): Record<string, { before: unknown; after: unknown }> {
  const flat = (p: EstatePolicy) => {
    const { approval, ...rest } = p;
    return { ...rest, ...Object.fromEntries(Object.entries(approval).map(([k, v]) => [`approval.${k}`, v])) } as Record<string, unknown>;
  };
  const a = flat(before);
  const b = flat(after);
  return Object.fromEntries(
    Object.keys(b)
      .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
      .map((k) => [k, { before: a[k], after: b[k] }]),
  );
}
