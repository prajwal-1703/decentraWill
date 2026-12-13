import { RoleType } from '@prisma/client';
import { DomainException } from '../../common/exceptions';

/**
 * The estate policy: a typed, versioned, data-driven rule set. It is stored as
 * JSON (WorkflowPolicy.rules) so new rules can be added without a migration;
 * `parsePolicy` fills defaults for anything an older version lacks.
 *
 * Every function in this file is pure and deterministic: same policy + same
 * facts = same decision. Callers audit each decision.
 */
export interface EstatePolicy {
  /** An accepted advocate attestation is required before finalization. */
  requiredAdvocate: boolean;
  /** Number of accepted witness attestations required before finalization. */
  requiredWitnesses: number;
  /** Testator and attesting participants must have VERIFIED identity (KYC). */
  requireKyc: boolean;
  /** A scanned, available legal document package must be attached to the version. */
  requireLegalDocument: boolean;
  approval: {
    /** Minimum number of votes cast for a proposal to be decidable. */
    quorum: number;
    /** Number of FOR votes needed to pass. */
    threshold: number;
    eligibleRoles: RoleType[];
    votingWindowDays: number;
  };
  /** Grace / challenge window after activation evidence is verified. */
  gracePeriodDays: number;
  proofOfLifeDays: number;
  reminderEveryDays: number;
  /** Missed checks before trusted participants are involved. */
  escalateAfterMissedChecks: number;
  /** Roles allowed to submit an activation request. */
  activationTriggerRoles: RoleType[];
  /** Evidence documents required before activation can be verified. */
  minActivationEvidence: number;
  /** Lifetime of controlled-release access grants. */
  releaseGrantDays: number;
  /** Blockchain-native transfers need a passed governance proposal. */
  transferRequiresGovernance: boolean;
}

export const DEFAULT_POLICY: EstatePolicy = {
  requiredAdvocate: true,
  requiredWitnesses: 2,
  requireKyc: true,
  requireLegalDocument: true,
  approval: { quorum: 2, threshold: 2, eligibleRoles: ['ADVOCATE', 'BENEFICIARY', 'EXECUTOR'], votingWindowDays: 7 },
  gracePeriodDays: 30,
  proofOfLifeDays: 90,
  reminderEveryDays: 7,
  escalateAfterMissedChecks: 2,
  activationTriggerRoles: ['ADVOCATE', 'EXECUTOR'],
  minActivationEvidence: 1,
  releaseGrantDays: 90,
  transferRequiresGovernance: true,
};

const VOTING_ROLES: RoleType[] = ['ADVOCATE', 'EXECUTOR', 'BENEFICIARY', 'WITNESS'];
const TRIGGER_ROLES: RoleType[] = ['EXECUTOR', 'ADVOCATE'];

function intInRange(errors: string[], name: string, value: unknown, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    errors.push(`${name} must be an integer between ${min} and ${max}`);
    return min;
  }
  return value as number;
}

function roleList(errors: string[], name: string, value: unknown, allowed: RoleType[]): RoleType[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((r) => !allowed.includes(r))) {
    errors.push(`${name} must be a non-empty list drawn from ${allowed.join(', ')}`);
    return [];
  }
  return [...new Set(value as RoleType[])].sort();
}

/**
 * Validates a (possibly partial) policy document and returns the complete,
 * normalised policy. Unknown keys are rejected so typos never silently pass.
 */
export function parsePolicy(input: unknown, base: EstatePolicy = DEFAULT_POLICY): EstatePolicy {
  const raw = (input ?? {}) as Record<string, any>;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new DomainException('POLICY_INVALID', 'Policy must be an object');
  const errors: string[] = [];

  const unknown = Object.keys(raw).filter((k) => !(k in DEFAULT_POLICY));
  if (unknown.length) errors.push(`Unknown policy keys: ${unknown.join(', ')}`);
  const unknownApproval = Object.keys(raw.approval ?? {}).filter((k) => !(k in DEFAULT_POLICY.approval));
  if (unknownApproval.length) errors.push(`Unknown approval keys: ${unknownApproval.join(', ')}`);

  const merged = { ...base, ...raw, approval: { ...base.approval, ...(raw.approval ?? {}) } };
  const bool = (name: keyof EstatePolicy) => {
    if (typeof merged[name] !== 'boolean') errors.push(`${name} must be true or false`);
    return merged[name] === true;
  };

  const policy: EstatePolicy = {
    requiredAdvocate: bool('requiredAdvocate'),
    requiredWitnesses: intInRange(errors, 'requiredWitnesses', merged.requiredWitnesses, 0, 10),
    requireKyc: bool('requireKyc'),
    requireLegalDocument: bool('requireLegalDocument'),
    approval: {
      quorum: intInRange(errors, 'approval.quorum', merged.approval.quorum, 1, 50),
      threshold: intInRange(errors, 'approval.threshold', merged.approval.threshold, 1, 50),
      eligibleRoles: roleList(errors, 'approval.eligibleRoles', merged.approval.eligibleRoles, VOTING_ROLES),
      votingWindowDays: intInRange(errors, 'approval.votingWindowDays', merged.approval.votingWindowDays, 1, 90),
    },
    gracePeriodDays: intInRange(errors, 'gracePeriodDays', merged.gracePeriodDays, 0, 365),
    proofOfLifeDays: intInRange(errors, 'proofOfLifeDays', merged.proofOfLifeDays, 1, 730),
    reminderEveryDays: intInRange(errors, 'reminderEveryDays', merged.reminderEveryDays, 1, 90),
    escalateAfterMissedChecks: intInRange(errors, 'escalateAfterMissedChecks', merged.escalateAfterMissedChecks, 1, 12),
    activationTriggerRoles: roleList(errors, 'activationTriggerRoles', merged.activationTriggerRoles, TRIGGER_ROLES),
    minActivationEvidence: intInRange(errors, 'minActivationEvidence', merged.minActivationEvidence, 1, 20),
    releaseGrantDays: intInRange(errors, 'releaseGrantDays', merged.releaseGrantDays, 1, 730),
    transferRequiresGovernance: bool('transferRequiresGovernance'),
  };
  if (policy.approval.threshold > policy.approval.quorum) errors.push('approval.threshold cannot exceed approval.quorum');

  if (errors.length) throw new DomainException('POLICY_INVALID', 'The policy is not valid', 400, { errors });
  return policy;
}

// ───────────────────────── PolicyEvaluator ─────────────────────────

export interface Requirement {
  key: string;
  label: string;
  satisfied: boolean;
  detail: string;
}

export interface Decision {
  allowed: boolean;
  requirements: Requirement[];
}

export interface FinalizationFacts {
  testatorKycVerified: boolean;
  /** Accepted attestations bound to the CURRENT content hash. */
  attestations: { userId: string; role: RoleType; kycVerified: boolean }[];
  testatorUserId: string;
  /** Documents attached to the version, by status. */
  legalDocumentsAvailable: number;
  documentsNotCleared: number;
  hasContent: boolean;
  openActivationCase: boolean;
}

const decide = (requirements: Requirement[]): Decision => ({ allowed: requirements.every((r) => r.satisfied), requirements });

/** Can this version be finalized? Returns the full checklist either way. */
export function evaluateFinalization(policy: EstatePolicy, facts: FinalizationFacts): Decision {
  const valid = facts.attestations.filter((a) => !policy.requireKyc || a.kycVerified);
  const advocates = valid.filter((a) => a.role === 'ADVOCATE');
  const witnesses = valid.filter((a) => a.role === 'WITNESS');
  // An advocate attesting their own will does not count: independence is required.
  const independentAdvocates = advocates.filter((a) => a.userId !== facts.testatorUserId);
  const overlap = advocates.some((a) => witnesses.some((w) => w.userId === a.userId)) || witnesses.some((w) => w.userId === facts.testatorUserId);

  const reqs: Requirement[] = [
    { key: 'CONTENT', label: 'Will content', satisfied: facts.hasContent, detail: facts.hasContent ? 'Structured content is present' : 'The will has no clauses or structured content yet' },
  ];
  if (policy.requireKyc) {
    reqs.push({ key: 'TESTATOR_KYC', label: 'Testator identity verification', satisfied: facts.testatorKycVerified, detail: facts.testatorKycVerified ? 'Identity verified' : 'The testator must complete identity verification' });
  }
  if (policy.requiredAdvocate) {
    reqs.push({ key: 'ADVOCATE', label: 'Advocate acknowledgement', satisfied: independentAdvocates.length >= 1, detail: independentAdvocates.length >= 1 ? 'An independent advocate has attested this exact version' : 'An independent advocate must attest this exact version' });
  }
  if (policy.requiredWitnesses > 0) {
    const distinct = new Set(witnesses.map((w) => w.userId)).size;
    reqs.push({ key: 'WITNESSES', label: 'Witness attestations', satisfied: distinct >= policy.requiredWitnesses, detail: `${distinct} of ${policy.requiredWitnesses} required witnesses have attested this exact version` });
  }
  reqs.push({ key: 'INDEPENDENCE', label: 'Independent participants', satisfied: !overlap, detail: overlap ? 'The same person cannot act as both advocate/testator and witness' : 'No conflict of interest detected' });
  if (policy.requireLegalDocument) {
    reqs.push({ key: 'LEGAL_DOCUMENT', label: 'Legal document package', satisfied: facts.legalDocumentsAvailable >= 1, detail: facts.legalDocumentsAvailable >= 1 ? 'A scanned legal document is attached' : 'Attach the signed legal document package' });
  }
  reqs.push({ key: 'DOCUMENTS_CLEARED', label: 'Document security scan', satisfied: facts.documentsNotCleared === 0, detail: facts.documentsNotCleared === 0 ? 'All attached documents passed scanning' : `${facts.documentsNotCleared} attached document(s) are still scanning or quarantined` });
  reqs.push({ key: 'NO_ACTIVATION', label: 'No activation in progress', satisfied: !facts.openActivationCase, detail: facts.openActivationCase ? 'An activation case is open for this estate' : 'No activation case is open' });
  return decide(reqs);
}

export interface Tally {
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  /** Distinct active participants currently eligible to vote. */
  eligibleVoters: number;
}

/**
 * Proposal outcome. PASSED needs quorum AND threshold. REJECTED as soon as the
 * threshold is mathematically unreachable. Otherwise the proposal stays OPEN
 * (and becomes EXPIRED at its deadline).
 */
export function evaluateProposal(rule: { quorum: number; threshold: number }, tally: Tally): 'OPEN' | 'PASSED' | 'REJECTED' {
  const cast = tally.votesFor + tally.votesAgainst + tally.votesAbstain;
  if (cast >= rule.quorum && tally.votesFor >= rule.threshold) return 'PASSED';
  const remaining = Math.max(tally.eligibleVoters - cast, 0);
  if (tally.votesFor + remaining < rule.threshold) return 'REJECTED';
  return 'OPEN';
}

export interface ReleaseFacts {
  activationStatus: string;
  proposalStatus: string | null;
  gracePeriodEndsAt: Date | null;
  now: Date;
  activeVersionAnchored: boolean;
}

/** Controlled release prerequisites (acceptance test 6). */
export function evaluateRelease(facts: ReleaseFacts): Decision {
  const graceOver = !!facts.gracePeriodEndsAt && facts.gracePeriodEndsAt <= facts.now;
  return decide([
    { key: 'ACTIVATION_APPROVED', label: 'Activation approved', satisfied: facts.activationStatus === 'APPROVED', detail: `Activation case is ${facts.activationStatus}` },
    { key: 'GRACE_ELAPSED', label: 'Grace / challenge window elapsed', satisfied: graceOver, detail: graceOver ? 'The grace period has ended' : 'The grace period is still running' },
    { key: 'GOVERNANCE_PASSED', label: 'Governance approval', satisfied: facts.proposalStatus === 'PASSED' || facts.proposalStatus === 'EXECUTED', detail: `Approval proposal is ${facts.proposalStatus ?? 'missing'}` },
    { key: 'ACTIVE_WILL', label: 'Active will version', satisfied: facts.activeVersionAnchored, detail: facts.activeVersionAnchored ? 'An active finalized version exists' : 'There is no active finalized will version' },
  ]);
}

// ───────────────────────── Workflow definitions ─────────────────────────

export interface TaskTemplate {
  type: string;
  title: string;
  role: RoleType;
  /** Number of task instances; a function reads it from the policy. */
  count?: (policy: EstatePolicy) => number;
}

export interface WorkflowDefinition {
  title: string;
  /** May be started through POST /estates/:id/workflow/trigger. */
  manual: boolean;
  startRoles: RoleType[];
  tasks: TaskTemplate[];
}

/** Workflows are data: adding one means adding an entry, not new branching code. */
export const WORKFLOW_DEFINITIONS: Record<string, WorkflowDefinition> = {
  WILL_VERIFICATION: {
    title: 'Will verification',
    manual: false,
    startRoles: ['TESTATOR', 'ADVOCATE'],
    tasks: [
      { type: 'ADVOCATE_REVIEW', title: 'Advocate review and acknowledgement', role: 'ADVOCATE', count: (p) => (p.requiredAdvocate ? 1 : 0) },
      { type: 'WITNESS_ATTESTATION', title: 'Witness attestation', role: 'WITNESS', count: (p) => p.requiredWitnesses },
    ],
  },
  INHERITANCE_EXECUTION: {
    title: 'Inheritance execution',
    manual: false,
    startRoles: ['EXECUTOR'],
    tasks: [
      { type: 'EXECUTOR_ACKNOWLEDGE_MANDATE', title: 'Executor acknowledges the execution mandate', role: 'EXECUTOR' },
      { type: 'LEGAL_PREREQUISITES', title: 'Advocate confirms legal / probate prerequisites', role: 'ADVOCATE' },
      { type: 'DISTRIBUTION_COORDINATION', title: 'Executor coordinates asset distribution', role: 'EXECUTOR' },
    ],
  },
  ESTATE_REVIEW: {
    title: 'Periodic estate review',
    manual: true,
    startRoles: ['TESTATOR', 'ADVOCATE'],
    tasks: [{ type: 'ADVOCATE_ESTATE_REVIEW', title: 'Advocate reviews estate records and policy', role: 'ADVOCATE' }],
  },
};
