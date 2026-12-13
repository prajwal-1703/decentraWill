import { Injectable, Logger } from '@nestjs/common';
import { Prisma, RoleType } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../database/prisma.service';
import { OutboxService } from '../../jobs/outbox.service';
import { config } from '../../config/configuration';
import { metrics } from '../../common/observability';
import { NotFoundException } from '../../common/exceptions';

export interface OutboundMessage {
  to: string;
  channel: string;
  subject: string;
  body: string;
}

/** Delivery channel adapter (email, SMS, push, ...). No vendor is hardcoded. */
export interface NotificationProvider {
  readonly name: string;
  send(message: OutboundMessage): Promise<void>;
}

/**
 * In-memory provider used only in automated tests (NOTIFICATION_PROVIDER=mock).
 */
export class MockNotificationProvider implements NotificationProvider {
  readonly name = 'mock';
  private readonly logger = new Logger('MockNotificationProvider');
  readonly mailbox: (OutboundMessage & { at: string })[] = [];

  async send(message: OutboundMessage): Promise<void> {
    this.mailbox.unshift({ ...message, at: new Date().toISOString() });
    if (this.mailbox.length > 200) this.mailbox.length = 200;
    this.logger.log(`[${message.channel}] to=${message.to} subject="${message.subject}"`);
  }
}

/** Real SMTP delivery adapter (Gmail, SendGrid, SES SMTP, Mailpit, etc.). */
export class SmtpNotificationProvider implements NotificationProvider {
  readonly name = 'smtp';
  private readonly logger = new Logger('SmtpNotificationProvider');
  private readonly transporter: nodemailer.Transporter;

  constructor(private readonly smtp: typeof config.smtp) {
    if (!smtp.host || !smtp.user || !smtp.pass) {
      throw new Error('NOTIFICATION_PROVIDER=smtp requires SMTP_HOST, SMTP_USER, and SMTP_PASS');
    }
    this.transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
    });
  }

  async send(message: OutboundMessage): Promise<void> {
    if (message.channel !== 'EMAIL') {
      throw new Error(`SMS/PUSH gateway is not configured for channel ${message.channel}; use EMAIL`);
    }
    await this.transporter.sendMail({
      from: this.smtp.from,
      to: message.to,
      subject: message.subject,
      text: message.body,
    });
    this.logger.log(`[SMTP] sent email to=${message.to} subject="${message.subject}"`);
  }
}

export type NotificationCategory =
  | 'SECURITY'
  | 'WILL'
  | 'VERIFICATION'
  | 'WITNESS'
  | 'GOVERNANCE'
  | 'PROOF_OF_LIFE'
  | 'INHERITANCE'
  | 'ASSET'
  | 'SYSTEM';

export interface NotifyInput {
  userId: string;
  estateId?: string | null;
  type: string;
  category: NotificationCategory;
  priority?: 'NORMAL' | 'HIGH' | 'CRITICAL';
  channel?: string;
  subject: string;
  /** Minimal, non-sensitive text. Never will content, PII or asset details. */
  message: string;
  /** In-app path the user is sent to after authenticating. */
  linkPath?: string;
  /** One notification per (business event, user). Replays are ignored. */
  dedupeKey: string;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);
  readonly provider: NotificationProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {
    if (config.providers.notification === 'smtp') {
      this.provider = new SmtpNotificationProvider(config.smtp);
    } else if (config.providers.notification === 'mock') {
      this.provider = new MockNotificationProvider();
    } else {
      throw new Error(`NOTIFICATION_PROVIDER=${config.providers.notification} is not implemented; implement NotificationProvider and register it here`);
    }
  }

  /**
   * Records a notification and its outbox event inside the caller's
   * transaction. Delivery happens later on the `notifications` queue.
   */
  async notify(tx: Prisma.TransactionClient, input: NotifyInput): Promise<void> {
    const id = randomUUID();
    const created = await tx.notification.createMany({
      data: [
        {
          id,
          userId: input.userId,
          estateId: input.estateId ?? null,
          type: input.type,
          category: input.category,
          priority: input.priority ?? 'NORMAL',
          channel: input.channel ?? 'EMAIL',
          subject: input.subject,
          message: input.message,
          linkPath: input.linkPath,
          dedupeKey: `${input.dedupeKey}:${input.userId}`,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 1) await this.outbox.add(tx, 'NOTIFICATION', id, 'CREATED');
  }

  /** Notifies every active member of the estate holding one of `roles`. */
  async notifyRoles(tx: Prisma.TransactionClient, estateId: string, roles: RoleType[], input: Omit<NotifyInput, 'userId' | 'estateId'>, exceptUserId?: string) {
    const members = await tx.estateMembership.findMany({
      where: { estateId, status: 'ACTIVE', role: { in: roles } },
      select: { userId: true },
      distinct: ['userId'],
    });
    for (const m of members) {
      if (m.userId !== exceptUserId) await this.notify(tx, { ...input, userId: m.userId, estateId });
    }
  }

  /** Queue consumer. Idempotent: an already-sent notification is skipped. */
  async deliver(notificationId: string): Promise<void> {
    const n = await this.prisma.notification.findUnique({ where: { id: notificationId }, include: { user: { select: { id: true, email: true, profile: { select: { phone: true, phoneVerifiedAt: true } } } } } });
    if (!n || n.status === 'SENT') return;
    try {
      const link = n.linkPath ? `\n\nSign in to view: ${config.webUrl}${n.linkPath}` : `\n\nSign in to view: ${config.webUrl}`;
      // SMS only ever goes to a verified number, otherwise email (a missing number
      // never fixes itself on retry, and reminders must not be lost). Push providers address the account id.
      const phone = n.user.profile?.phoneVerifiedAt ? n.user.profile.phone : null;
      const channel = n.channel === 'SMS' && !phone ? 'EMAIL' : n.channel;
      const to = channel === 'SMS' ? phone! : channel === 'PUSH' ? n.user.id : n.user.email;
      await this.provider.send({ to, channel, subject: n.subject, body: n.message + link });
      await this.prisma.notification.update({ where: { id: n.id }, data: { status: 'SENT', sentAt: new Date(), attempts: { increment: 1 }, lastError: null } });
    } catch (err: any) {
      metrics.inc('dw_notification_failures_total', { channel: n.channel });
      await this.prisma.notification.update({
        where: { id: n.id },
        data: { status: 'FAILED', attempts: { increment: 1 }, lastError: String(err.message).slice(0, 300) },
      });
      throw err;
    }
  }

  /**
   * Sends a message that carries a one-time secret (verification link, reset
   * link, OTP). It is deliberately NOT stored in the Notification table or in
   * Redis, and is sent without blocking the request.
   */
  sendSecret(to: string, subject: string, body: string, channel: 'EMAIL' | 'SMS' = 'EMAIL'): void {
    void this.provider.send({ to, channel, subject, body }).catch((err) => {
      metrics.inc('dw_notification_failures_total', { channel });
      this.logger.error(`Secret ${channel} delivery failed: ${err.message}`);
    });
  }

  async list(userId: string, opts: { limit?: number; cursor?: string; unread?: boolean; category?: string }) {
    const take = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const rows = await this.prisma.notification.findMany({
      where: { userId, ...(opts.unread ? { readAt: null } : {}), ...(opts.category ? { category: opts.category } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: { id: true, estateId: true, type: true, category: true, priority: true, subject: true, message: true, linkPath: true, readAt: true, createdAt: true },
    });
    const items = rows.slice(0, take);
    const unreadCount = await this.prisma.notification.count({ where: { userId, readAt: null } });
    return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null, unreadCount };
  }

  async markRead(userId: string, notificationId: string) {
    const res = await this.prisma.notification.updateMany({ where: { id: notificationId, userId, readAt: null }, data: { readAt: new Date() } });
    if (res.count === 0 && !(await this.prisma.notification.findFirst({ where: { id: notificationId, userId }, select: { id: true } }))) {
      throw new NotFoundException('Notification not found');
    }
    return { id: notificationId, read: true };
  }

  async markAllRead(userId: string) {
    const res = await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    return { updated: res.count };
  }
}
