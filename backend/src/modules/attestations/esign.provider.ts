import { createHmac, randomUUID, timingSafeEqual } from 'crypto';

export interface ESignEvent {
  providerEventId: string;
  envelopeId: string;
  outcome: 'COMPLETED' | 'DECLINED';
}

/**
 * Digital-signature vendor boundary (DocuSign, Adobe Sign, ...). The vendor
 * collects the signature on its own page and reports back through a signed
 * webhook. A completed envelope is evidence of the act, not proof of legal validity.
 */
export interface ESignProvider {
  readonly name: string;
  createEnvelope(input: { signerEmail: string; title: string; contentHash: string }): Promise<{ envelopeId: string; signingUrl: string | null }>;
  /** Authenticates and normalises a callback. Throws if the signature is wrong. */
  handleWebhook(rawBody: string, signature: string | undefined): ESignEvent;
}

/** Local stand-in: envelopes are completed through the dev-only endpoint, which sends a signed webhook. */
export class MockESignProvider implements ESignProvider {
  readonly name = 'mock-esign';
  constructor(private readonly secret: string) {}

  async createEnvelope() {
    return { envelopeId: `env_${randomUUID()}`, signingUrl: null };
  }

  signWebhook(body: object) {
    const rawBody = JSON.stringify(body);
    return { rawBody, signature: createHmac('sha256', this.secret).update(rawBody).digest('hex') };
  }

  handleWebhook(rawBody: string, signature: string | undefined): ESignEvent {
    const expected = createHmac('sha256', this.secret).update(rawBody).digest();
    const given = Buffer.from(signature ?? '', 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Invalid webhook signature');
    const body = JSON.parse(rawBody);
    if (!body.eventId || !body.envelopeId || !['COMPLETED', 'DECLINED'].includes(body.outcome)) throw new Error('Malformed webhook payload');
    return { providerEventId: `${this.name}:${body.eventId}`, envelopeId: body.envelopeId, outcome: body.outcome };
  }
}
