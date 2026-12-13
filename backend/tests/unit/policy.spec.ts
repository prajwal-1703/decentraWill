import { DEFAULT_POLICY, FinalizationFacts, WORKFLOW_DEFINITIONS, evaluateFinalization, evaluateProposal, evaluateRelease, parsePolicy } from '../../src/modules/workflows/policy';
import { RateLimitGuard, signAccessToken, signStepUpToken, verifyStepUpToken } from '../../src/common/guards';
import { traceIdFromTraceparent } from '../../src/common/request-context';

const facts = (over: Partial<FinalizationFacts> = {}): FinalizationFacts => ({
  testatorKycVerified: true,
  testatorUserId: 'testator',
  attestations: [
    { userId: 'adv', role: 'ADVOCATE', kycVerified: true },
    { userId: 'w1', role: 'WITNESS', kycVerified: true },
    { userId: 'w2', role: 'WITNESS', kycVerified: true },
  ],
  legalDocumentsAvailable: 1,
  documentsNotCleared: 0,
  hasContent: true,
  openActivationCase: false,
  ...over,
});
const failed = (d: { requirements: { key: string; satisfied: boolean }[] }) => d.requirements.filter((r) => !r.satisfied).map((r) => r.key);

describe('Policy model', () => {
  it('fills defaults, merges partial updates and normalises role lists', () => {
    expect(parsePolicy({})).toEqual(DEFAULT_POLICY);
    const p = parsePolicy({ requiredWitnesses: 3, approval: { quorum: 3, eligibleRoles: ['EXECUTOR', 'ADVOCATE', 'EXECUTOR'] } });
    expect(p.requiredWitnesses).toBe(3);
    expect(p.approval).toEqual({ quorum: 3, threshold: 2, eligibleRoles: ['ADVOCATE', 'EXECUTOR'], votingWindowDays: 7 });
    expect(p.gracePeriodDays).toBe(30);
    // The spec's example document is accepted (extra knobs default).
    expect(parsePolicy({ requiredAdvocate: true, requiredWitnesses: 2, approval: { quorum: 3, threshold: 3, eligibleRoles: ['ADVOCATE', 'EXECUTOR', 'BENEFICIARY'] }, gracePeriodDays: 30, proofOfLifeDays: 90, reminderEveryDays: 7 }).approval.threshold).toBe(3);
  });

  it.each([
    [{ approval: { threshold: 5, quorum: 2 } }, /threshold cannot exceed/],
    [{ requiredWitnesses: -1 }, /requiredWitnesses/],
    [{ requiredWitnesses: 2.5 }, /requiredWitnesses/],
    [{ gracePeriodDays: 'ten' }, /gracePeriodDays/],
    [{ approval: { eligibleRoles: [] } }, /eligibleRoles/],
    [{ approval: { eligibleRoles: ['TESTATOR'] } }, /eligibleRoles/],
    [{ activationTriggerRoles: ['BENEFICIARY'] }, /activationTriggerRoles/],
    [{ requiredAdvocate: 'yes' }, /requiredAdvocate/],
    [{ notARule: 1 }, /Unknown policy keys/],
    [{ approval: { bogus: 1 } }, /Unknown approval keys/],
  ])('rejects invalid policy %j', (input, message) => {
    try {
      parsePolicy(input);
      throw new Error('expected POLICY_INVALID');
    } catch (err: any) {
      expect(err.code).toBe('POLICY_INVALID');
      expect(JSON.stringify(err.details)).toMatch(message);
    }
  });
});

describe('PolicyEvaluator: finalization', () => {
  it('allows when every requirement is met, and is deterministic', () => {
    const d1 = evaluateFinalization(DEFAULT_POLICY, facts());
    expect(d1.allowed).toBe(true);
    expect(evaluateFinalization(DEFAULT_POLICY, facts())).toEqual(d1);
  });

  it('reports each missing requirement', () => {
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ attestations: [] })))).toEqual(['ADVOCATE', 'WITNESSES']);
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ testatorKycVerified: false })))).toEqual(['TESTATOR_KYC']);
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ legalDocumentsAvailable: 0 })))).toEqual(['LEGAL_DOCUMENT']);
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ documentsNotCleared: 1 })))).toEqual(['DOCUMENTS_CLEARED']);
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ hasContent: false })))).toEqual(['CONTENT']);
    expect(failed(evaluateFinalization(DEFAULT_POLICY, facts({ openActivationCase: true })))).toEqual(['NO_ACTIVATION']);
  });

  it('counts distinct, identity-verified, independent participants only', () => {
    // The same witness twice is one witness.
    const dup = facts({ attestations: [{ userId: 'adv', role: 'ADVOCATE', kycVerified: true }, { userId: 'w1', role: 'WITNESS', kycVerified: true }, { userId: 'w1', role: 'WITNESS', kycVerified: true }] });
    expect(failed(evaluateFinalization(DEFAULT_POLICY, dup))).toEqual(['WITNESSES']);
    // A witness without verified identity does not count when KYC is required...
    const noKyc = facts({ attestations: [{ userId: 'adv', role: 'ADVOCATE', kycVerified: true }, { userId: 'w1', role: 'WITNESS', kycVerified: true }, { userId: 'w2', role: 'WITNESS', kycVerified: false }] });
    expect(failed(evaluateFinalization(DEFAULT_POLICY, noKyc))).toEqual(['WITNESSES']);
    // ...and does when the policy turns the requirement off.
    expect(evaluateFinalization({ ...DEFAULT_POLICY, requireKyc: false }, noKyc).allowed).toBe(true);
    // A testator acting as their own advocate needs an independent one.
    const self = facts({ attestations: [{ userId: 'testator', role: 'ADVOCATE', kycVerified: true }, { userId: 'w1', role: 'WITNESS', kycVerified: true }, { userId: 'w2', role: 'WITNESS', kycVerified: true }] });
    expect(failed(evaluateFinalization(DEFAULT_POLICY, self))).toEqual(['ADVOCATE']);
    // Advocate and witness must be different people.
    const overlap = facts({ attestations: [{ userId: 'adv', role: 'ADVOCATE', kycVerified: true }, { userId: 'adv', role: 'WITNESS', kycVerified: true }, { userId: 'w2', role: 'WITNESS', kycVerified: true }] });
    expect(failed(evaluateFinalization(DEFAULT_POLICY, overlap))).toEqual(['INDEPENDENCE']);
  });

  it('follows the policy: no advocate / no witnesses / no document required', () => {
    const relaxed = { ...DEFAULT_POLICY, requiredAdvocate: false, requiredWitnesses: 0, requireLegalDocument: false };
    const d = evaluateFinalization(relaxed, facts({ attestations: [], legalDocumentsAvailable: 0 }));
    expect(d.allowed).toBe(true);
    expect(d.requirements.map((r) => r.key)).not.toEqual(expect.arrayContaining(['ADVOCATE', 'WITNESSES', 'LEGAL_DOCUMENT']));
  });
});

describe('PolicyEvaluator: voting', () => {
  const rule = { quorum: 3, threshold: 2 };
  const tally = (f: number, a: number, ab: number, eligible = 4) => ({ votesFor: f, votesAgainst: a, votesAbstain: ab, eligibleVoters: eligible });

  it('needs both quorum and threshold to pass', () => {
    expect(evaluateProposal(rule, tally(2, 0, 0))).toBe('OPEN'); // threshold met, quorum not
    expect(evaluateProposal(rule, tally(2, 1, 0))).toBe('PASSED');
    expect(evaluateProposal(rule, tally(2, 0, 1))).toBe('PASSED'); // abstentions count towards quorum
    expect(evaluateProposal(rule, tally(1, 1, 0))).toBe('OPEN');
  });

  it('rejects as soon as the threshold is unreachable', () => {
    expect(evaluateProposal(rule, tally(0, 3, 0))).toBe('REJECTED');
    expect(evaluateProposal(rule, tally(1, 2, 1))).toBe('REJECTED');
    expect(evaluateProposal(rule, tally(1, 2, 0))).toBe('OPEN'); // one voter left could still make it 2
    expect(evaluateProposal({ quorum: 2, threshold: 2 }, tally(0, 0, 0, 1))).toBe('REJECTED'); // too few eligible voters
    expect(evaluateProposal({ quorum: 1, threshold: 1 }, tally(1, 0, 0, 1))).toBe('PASSED');
  });
});

describe('PolicyEvaluator: controlled release', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const base = { activationStatus: 'APPROVED', proposalStatus: 'PASSED', gracePeriodEndsAt: new Date('2026-05-01T00:00:00Z'), now, activeVersionAnchored: true };

  it('requires approval, an elapsed grace period, passed governance and an active will', () => {
    expect(evaluateRelease(base).allowed).toBe(true);
    expect(failed(evaluateRelease({ ...base, activationStatus: 'GRACE' }))).toEqual(['ACTIVATION_APPROVED']);
    expect(failed(evaluateRelease({ ...base, gracePeriodEndsAt: new Date('2026-07-01T00:00:00Z') }))).toEqual(['GRACE_ELAPSED']);
    expect(failed(evaluateRelease({ ...base, gracePeriodEndsAt: null }))).toEqual(['GRACE_ELAPSED']);
    expect(failed(evaluateRelease({ ...base, proposalStatus: 'OPEN' }))).toEqual(['GOVERNANCE_PASSED']);
    expect(failed(evaluateRelease({ ...base, proposalStatus: null }))).toEqual(['GOVERNANCE_PASSED']);
    expect(failed(evaluateRelease({ ...base, activeVersionAnchored: false }))).toEqual(['ACTIVE_WILL']);
  });
});

describe('Workflow definitions are data', () => {
  it('derive task counts from the policy', () => {
    const tasks = (p = DEFAULT_POLICY) => WORKFLOW_DEFINITIONS.WILL_VERIFICATION.tasks.flatMap((t) => Array.from({ length: t.count ? t.count(p) : 1 }, () => t.type));
    expect(tasks()).toEqual(['ADVOCATE_REVIEW', 'WITNESS_ATTESTATION', 'WITNESS_ATTESTATION']);
    expect(tasks({ ...DEFAULT_POLICY, requiredAdvocate: false, requiredWitnesses: 3 })).toEqual(['WITNESS_ATTESTATION', 'WITNESS_ATTESTATION', 'WITNESS_ATTESTATION']);
    expect(Object.values(WORKFLOW_DEFINITIONS).filter((d) => d.manual).length).toBeGreaterThanOrEqual(1);
  });
});

describe('Tokens, rate limiting and trace context', () => {
  it('step-up proofs are bound to user and session and are not interchangeable with access tokens', () => {
    const proof = signStepUpToken('u1', 's1', 'pwd');
    expect(verifyStepUpToken(proof, 'u1', 's1')).toBe('valid');
    expect(verifyStepUpToken(proof, 'u2', 's1')).toBe('invalid');
    expect(verifyStepUpToken(proof, 'u1', 's2')).toBe('invalid');
    expect(verifyStepUpToken(signAccessToken('u1', 's1'), 'u1', 's1')).toBe('invalid');
    expect(verifyStepUpToken(undefined, 'u1', 's1')).toBe('missing');
    expect(verifyStepUpToken('garbage', 'u1', 's1')).toBe('invalid');
  });

  it('the rate limiter shares counters through Redis, isolates clients, and falls back when Redis is down', async () => {
    const headers: Record<string, string> = {};
    const context = (ip: string) =>
      ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ ip }), getResponse: () => ({ setHeader: (k: string, v: string) => (headers[k] = v) }) }) }) as any;
    const limit = Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE);
    const ip = `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
    const a = new RateLimitGuard({ getAllAndOverride: () => 'auth' } as any);
    const b = new RateLimitGuard({ getAllAndOverride: () => 'auth' } as any); // a second "replica"
    try {
      expect(await a.canActivate(context(ip))).toBe(true); // creates the counter with a TTL
      await (a as any).redis.set(`dw-test:rl:auth:${ip}`, limit, 'KEEPTTL');
      await expect(b.canActivate(context(ip))).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });
      expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
      expect(Number(await (a as any).redis.pttl(`dw-test:rl:auth:${ip}`))).toBeGreaterThan(0);
      expect(await b.canActivate(context(`${ip}9`))).toBe(true); // another client is unaffected
    } finally {
      await (a as any).redis.del(`dw-test:rl:auth:${ip}`);
      a.onModuleDestroy();
      b.onModuleDestroy();
    }
    // Redis gone: the per-process window still limits.
    (b as any).windows.set(`dw-test:rl:auth:${ip}`, { count: limit, resetAt: Date.now() + 30_000 });
    await expect(b.canActivate(context(ip))).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('parses W3C traceparent headers', () => {
    expect(traceIdFromTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(traceIdFromTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01')).toBeUndefined();
    expect(traceIdFromTraceparent('nonsense')).toBeUndefined();
    expect(traceIdFromTraceparent(undefined)).toBeUndefined();
  });
});
