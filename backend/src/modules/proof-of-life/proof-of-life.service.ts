import { Injectable } from '@nestjs/common';
import { Prisma, ProofOfLifeCycle } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { ConflictException, NotFoundException } from '../../common/exceptions';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Proof-of-life is NOT a death detector. It records evidence that the
 * testator is active and reachable. Missed checks lead to reminders, then to
 * involving trusted participants and opening a verification case - and to
 * nothing else. No code path here touches the will, an activation case or
 * any release: only people, with evidence, can start activation.
 */
@Injectable()
export class ProofOfLifeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
  ) {}

  async getStatus(userId: string, estateId: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view proof-of-life status');
    const cycle = await this.prisma.proofOfLifeCycle.findUnique({ where: { estateId }, include: { checks: { orderBy: { scheduledAt: 'desc' }, take: 20 } } });
    if (!cycle) throw new NotFoundException('Proof-of-life is not configured for this estate');
    const { rules } = await this.workflows.activePolicy(estateId);
    const now = Date.now();
    const dueSoon = cycle.status === 'ACTIVE' && cycle.nextCheckAt.getTime() - now <= Math.min(rules.reminderEveryDays, 14) * DAY;
    return {
      estateId,
      // Display status: ACTIVE | DUE_SOON | ACTION_REQUIRED | REMINDER | UNDER_VERIFICATION | PAUSED
      status: cycle.status === 'DUE' ? 'ACTION_REQUIRED' : dueSoon ? 'DUE_SOON' : cycle.status,
      intervalDays: cycle.intervalDays,
      reminderEveryDays: rules.reminderEveryDays,
      escalateAfterMissedChecks: rules.escalateAfterMissedChecks,
      lastConfirmedAt: cycle.lastConfirmedAt,
      nextCheckAt: cycle.nextCheckAt,
      missedChecksCount: cycle.missedChecksCount,
      verificationCaseId: cycle.verificationCaseId,
      verificationMethod: 'Authenticated check-in by the testator',
      notice: 'Proof-of-life checks help trigger verification workflows. Missing a check does not independently establish death.',
      checks: cycle.checks.map((c) => ({ id: c.id, scheduledAt: c.scheduledAt, respondedAt: c.respondedAt, status: c.status, channel: c.channel })),
    };
  }

  /** The testator confirms they are active. Clears reminders and any open inquiry. */
  async respond(userId: string, estateId: string) {
    await this.access.require(userId, estateId, ['TESTATOR'], 'confirm proof-of-life');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ProofOfLifeCycle" WHERE "estateId" = ${estateId} FOR UPDATE`;
      const cycle = await tx.proofOfLifeCycle.findUnique({ where: { estateId } });
      if (!cycle) throw new NotFoundException('Proof-of-life is not configured for this estate');
      if (cycle.status === 'PAUSED') throw new ConflictException('WORKFLOW_INVALID_STATE', 'Proof-of-life starts once a will version is active');

      const now = new Date();
      const pending = await tx.proofOfLifeCheck.updateMany({ where: { cycleId: cycle.id, status: 'PENDING' }, data: { status: 'CONFIRMED', respondedAt: now } });
      if (pending.count === 0) await tx.proofOfLifeCheck.create({ data: { cycleId: cycle.id, scheduledAt: now, respondedAt: now, status: 'CONFIRMED', channel: 'APP' } });
      if (cycle.verificationCaseId) {
        await tx.verificationCase.updateMany({ where: { id: cycle.verificationCaseId, status: 'OPEN' }, data: { status: 'CLOSED', resolvedAt: now, resolvedBy: userId, notes: 'Testator confirmed proof-of-life' } });
      }
      const nextCheckAt = new Date(now.getTime() + cycle.intervalDays * DAY);
      await tx.proofOfLifeCycle.update({ where: { id: cycle.id }, data: { status: 'ACTIVE', lastConfirmedAt: now, nextCheckAt, missedChecksCount: 0, lastReminderAt: null, verificationCaseId: null } });
      await this.audit.log({ actorId: userId, estateId, eventType: 'PROOF_OF_LIFE_CONFIRMED', resourceType: 'PROOF_OF_LIFE', resourceId: cycle.id, metadata: { nextCheckAt } }, tx);
      return { estateId, status: 'ACTIVE', lastConfirmedAt: now, nextCheckAt };
    });
  }

  /** Scheduled sweep (proof-of-life queue): advances every cycle that is due. */
  async sweep(now = new Date()): Promise<number> {
    const due = await this.prisma.proofOfLifeCycle.findMany({
      where: { status: { in: ['ACTIVE', 'DUE', 'REMINDER'] }, nextCheckAt: { lte: now }, estate: { status: 'ACTIVE' } },
      select: { id: true },
      take: 200,
    });
    let advanced = 0;
    for (const { id } of due) {
      if (await this.advance(id, now)) advanced += 1;
    }
    return advanced;
  }

  /**
   * One step of the escalation ladder for one cycle:
   *   ACTIVE --due--> DUE (notify testator)
   *   DUE/REMINDER --reminder interval elapsed, still silent--> missed check;
   *       below the threshold: REMINDER on a second channel,
   *       at the threshold: notify trusted participants + open a
   *       verification case (UNDER_VERIFICATION).
   */
  private async advance(cycleId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ProofOfLifeCycle" WHERE "id" = ${cycleId} FOR UPDATE`;
      const cycle = await tx.proofOfLifeCycle.findUniqueOrThrow({ where: { id: cycleId } });
      if (!['ACTIVE', 'DUE', 'REMINDER'].includes(cycle.status) || cycle.nextCheckAt > now) return false;
      const { rules } = await this.workflows.activePolicy(cycle.estateId, tx);

      if (cycle.status === 'ACTIVE') {
        await tx.proofOfLifeCheck.create({ data: { cycleId, scheduledAt: cycle.nextCheckAt, channel: 'EMAIL' } });
        await tx.proofOfLifeCycle.update({ where: { id: cycleId }, data: { status: 'DUE', lastReminderAt: now } });
        await this.notifyTestator(tx, cycle, 'PROOF_OF_LIFE_DUE', 'Proof-of-life check-in is due', 'Please sign in and confirm your proof-of-life check-in.', 'EMAIL', `pol-due:${cycleId}:${cycle.nextCheckAt.getTime()}`);
        await this.audit.log({ estateId: cycle.estateId, eventType: 'PROOF_OF_LIFE_DUE', resourceType: 'PROOF_OF_LIFE', resourceId: cycleId }, tx);
        return true;
      }

      const since = cycle.lastReminderAt ?? cycle.nextCheckAt;
      if (now.getTime() - since.getTime() < rules.reminderEveryDays * DAY) return false;

      const missed = cycle.missedChecksCount + 1;
      await tx.proofOfLifeCheck.updateMany({ where: { cycleId, status: 'PENDING' }, data: { status: 'MISSED' } });

      if (missed < rules.escalateAfterMissedChecks) {
        await tx.proofOfLifeCheck.create({ data: { cycleId, scheduledAt: now, channel: 'SMS' } });
        await tx.proofOfLifeCycle.update({ where: { id: cycleId }, data: { status: 'REMINDER', missedChecksCount: missed, lastReminderAt: now } });
        await this.notifyTestator(tx, cycle, 'PROOF_OF_LIFE_REMINDER', 'Reminder: proof-of-life check-in is overdue', 'Your proof-of-life check-in is overdue. Please sign in and confirm.', 'SMS', `pol-reminder:${cycleId}:${missed}:${cycle.nextCheckAt.getTime()}`);
        await this.audit.log({ estateId: cycle.estateId, eventType: 'PROOF_OF_LIFE_MISSED', resourceType: 'PROOF_OF_LIFE', resourceId: cycleId, metadata: { missedChecksCount: missed } }, tx);
        return true;
      }

      // Escalation: involve trusted participants and open verification work.
      const inquiry = await tx.verificationCase.create({
        data: { estateId: cycle.estateId, type: 'PROOF_OF_LIFE_INQUIRY', status: 'OPEN', subjectUserId: cycle.testatorId, notes: `${missed} consecutive proof-of-life checks were missed. Trusted participants should attempt contact. This inquiry does not establish death.` },
      });
      await tx.proofOfLifeCycle.update({ where: { id: cycleId }, data: { status: 'UNDER_VERIFICATION', missedChecksCount: missed, lastReminderAt: now, verificationCaseId: inquiry.id } });
      await this.notifications.notifyRoles(tx, cycle.estateId, ['ADVOCATE', 'EXECUTOR'], { type: 'PROOF_OF_LIFE_ESCALATION', category: 'PROOF_OF_LIFE', priority: 'HIGH', subject: 'Proof-of-life checks were missed: verification required', message: 'The testator has not responded to repeated proof-of-life checks. Please attempt contact. This does not establish death; activation requires separate evidence.', linkPath: '/verification', dedupeKey: `pol-escalation:${inquiry.id}` });
      await this.notifyTestator(tx, cycle, 'PROOF_OF_LIFE_ESCALATION', 'Your trusted participants have been asked to contact you', 'You missed several proof-of-life check-ins. Sign in and confirm to close the inquiry.', 'EMAIL', `pol-escalation-testator:${inquiry.id}`);
      await this.audit.log({ estateId: cycle.estateId, eventType: 'PROOF_OF_LIFE_ESCALATED', resourceType: 'PROOF_OF_LIFE', resourceId: cycleId, metadata: { missedChecksCount: missed, verificationCaseId: inquiry.id } }, tx);
      return true;
    });
  }

  private notifyTestator(tx: Prisma.TransactionClient, cycle: ProofOfLifeCycle, type: string, subject: string, message: string, channel: string, dedupeKey: string) {
    return this.notifications.notify(tx, { userId: cycle.testatorId, estateId: cycle.estateId, type, category: 'PROOF_OF_LIFE', priority: 'HIGH', channel, subject, message, linkPath: '/testator/proof-of-life', dedupeKey });
  }

  backlog() {
    return this.prisma.proofOfLifeCycle.count({ where: { status: { in: ['DUE', 'REMINDER', 'UNDER_VERIFICATION'] } } });
  }
}
