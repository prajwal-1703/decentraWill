import { KycStatus } from '@prisma/client';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';

export interface KycWebhookEvent {
  providerEventId: string;
  providerReference: string;
  status: KycStatus;
  evidenceReference?: string;
  expiresAt?: Date;
}

/**
 * Provider-agnostic identity verification boundary. A production vendor is
 * added by implementing this interface; no domain code changes.
 */
export interface KycProvider {
  readonly name: string;
  startVerification(userId: string): Promise<{ providerReference: string; status: KycStatus; redirectUrl?: string }>;
  getStatus(providerReference: string): Promise<{ status: KycStatus }>;
  /** Authenticates the callback (signature) and normalises it. Throws if the signature is wrong. */
  handleWebhook(rawBody: string, signature: string | undefined): KycWebhookEvent;
  retrieveEvidenceReference(providerReference: string): Promise<string | null>;
  revokeVerification(providerReference: string): Promise<void>;
}

/**
 * Local provider for development and demos. Verifications stay PENDING until a
 * signed callback arrives; `signWebhook` lets the dev-only "complete mock KYC"
 * endpoint exercise the very same webhook path a real vendor would use.
 */
export class MockKycProvider implements KycProvider {
  readonly name = 'mock';
  constructor(private readonly webhookSecret: string) {}

  async startVerification() {
    return { providerReference: `mock_${randomUUID()}`, status: KycStatus.PENDING };
  }

  async getStatus() {
    return { status: KycStatus.PENDING };
  }

  signWebhook(body: object): { rawBody: string; signature: string } {
    const rawBody = JSON.stringify(body);
    return { rawBody, signature: createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex') };
  }

  handleWebhook(rawBody: string, signature: string | undefined): KycWebhookEvent {
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest();
    const given = Buffer.from(signature ?? '', 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Invalid webhook signature');
    const body = JSON.parse(rawBody);
    if (!body.eventId || !body.reference || !(body.status in KycStatus)) throw new Error('Malformed webhook payload');
    return {
      providerEventId: `mock:${body.eventId}`,
      providerReference: body.reference,
      status: body.status,
      evidenceReference: body.status === 'VERIFIED' ? `mock-evidence:${body.reference}` : undefined,
      expiresAt: body.status === 'VERIFIED' ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000) : undefined,
    };
  }

  async retrieveEvidenceReference(providerReference: string) {
    return `mock-evidence:${providerReference}`;
  }

  async revokeVerification() {
    /* nothing to call for the mock */
  }
}
