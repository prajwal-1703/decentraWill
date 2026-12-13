-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'LOCKED');

-- CreateEnum
CREATE TYPE "RoleType" AS ENUM ('TESTATOR', 'ADVOCATE', 'WITNESS', 'EXECUTOR', 'BENEFICIARY', 'ADMIN');

-- CreateEnum
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "WillStatus" AS ENUM ('DRAFT', 'VERIFICATION_PENDING', 'READY_TO_FINALIZE', 'FINALIZED', 'ACTIVE', 'SUPERSEDED', 'ACTIVATION_PENDING', 'VERIFICATION_WINDOW', 'GRACE_PERIOD', 'APPROVAL_PENDING', 'CONTROLLED_RELEASE', 'EXECUTION_COORDINATION', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADING', 'SCANNING', 'VERIFIED', 'QUARANTINED', 'AVAILABLE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BlockchainStatus" AS ENUM ('NOT_REQUESTED', 'PENDING', 'CONFIRMED', 'FAILED', 'RECONCILIATION_REQUIRED');

-- CreateEnum
CREATE TYPE "AccessStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AttestationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "KycStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('DRAFT', 'OPEN', 'PASSED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'EXECUTED');

-- CreateEnum
CREATE TYPE "VoteChoice" AS ENUM ('FOR', 'AGAINST', 'ABSTAIN');

-- CreateEnum
CREATE TYPE "VoteStatus" AS ENUM ('CAST', 'REVOKED', 'INVALID');

-- CreateEnum
CREATE TYPE "ActivationStatus" AS ENUM ('SUBMITTED', 'EVIDENCE_PENDING', 'VERIFICATION', 'CHALLENGED', 'GRACE', 'APPROVAL_PENDING', 'APPROVED', 'REJECTED', 'RELEASED', 'CLOSED');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'AUTHORIZATION_PENDING', 'READY', 'IN_PROGRESS', 'COMPLETED', 'FAILED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "SecuritySeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'PENDING',
    "isPlatformAdmin" BOOLEAN NOT NULL DEFAULT false,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fullName" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "kycStatus" "KycStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "kycReference" TEXT,
    "kycVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthIdentity" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "walletAddress" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "previousRefreshHash" TEXT,
    "userAgent" TEXT,
    "ipAddress" TEXT,
    "isRevoked" BOOLEAN NOT NULL DEFAULT false,
    "revokedReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OneTimeToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "context" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OneTimeToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KycVerification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerReference" TEXT NOT NULL,
    "status" "KycStatus" NOT NULL DEFAULT 'PENDING',
    "evidenceReference" TEXT,
    "metadata" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KycVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Estate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Estate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EstateMembership" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "RoleType" NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EstateMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ParticipantInvitation" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "RoleType" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedBy" TEXT,
    "revokedAt" TIMESTAMP(3),
    "invitedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParticipantInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Will" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'TESTATOR_LED',
    "status" "WillStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Will_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WillVersion" (
    "id" TEXT NOT NULL,
    "willId" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "versionNo" INTEGER NOT NULL,
    "status" "WillStatus" NOT NULL DEFAULT 'DRAFT',
    "content" JSONB,
    "contentHash" TEXT,
    "sha256" TEXT,
    "changeSummary" TEXT,
    "createdBy" TEXT NOT NULL,
    "finalizedBy" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WillVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WillClause" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "clauseNo" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WillClause_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "versionId" TEXT,
    "activationCaseId" TEXT,
    "category" TEXT NOT NULL DEFAULT 'OTHER',
    "sensitive" BOOLEAN NOT NULL DEFAULT true,
    "objectKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADING',
    "sha256" TEXT NOT NULL,
    "encryptedDek" TEXT NOT NULL,
    "dekIv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "scanResult" TEXT,
    "scannedAt" TIMESTAMP(3),
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "valuation" DECIMAL(18,2),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "isDigital" BOOLEAN NOT NULL DEFAULT false,
    "tokenStandard" TEXT,
    "tokenAddress" TEXT,
    "tokenId" TEXT,
    "chainId" INTEGER,
    "holderWallet" TEXT,
    "details" JSONB,
    "status" TEXT NOT NULL DEFAULT 'REGISTERED',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetDocument" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,

    CONSTRAINT "AssetDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetAllocation" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "beneficiaryId" TEXT NOT NULL,
    "percentage" DECIMAL(5,2),
    "fixedAmount" DECIMAL(18,2),
    "instructions" TEXT,
    "conditions" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssetAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferCase" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
    "executorId" TEXT,
    "beneficiaryId" TEXT NOT NULL,
    "recipientWallet" TEXT,
    "amount" TEXT,
    "externalRef" TEXT,
    "requiredEvidence" JSONB,
    "evidence" JSONB,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "proposalId" TEXT,
    "txHash" TEXT,
    "chainStatus" "BlockchainStatus" NOT NULL DEFAULT 'NOT_REQUESTED',
    "failureReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransferCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attestation" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "RoleType" NOT NULL,
    "method" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "signature" TEXT,
    "provider" TEXT,
    "evidence" JSONB,
    "status" "AttestationStatus" NOT NULL DEFAULT 'PENDING',
    "attestedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Attestation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationCase" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "subjectUserId" TEXT,
    "openedBy" TEXT,
    "resolvedBy" TEXT,
    "activationCaseId" TEXT,
    "evidenceRef" TEXT,
    "providerRef" TEXT,
    "notes" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerificationCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowPolicy" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "rules" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowInstance" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "refType" TEXT,
    "refId" TEXT,
    "metadata" JSONB,
    "startedBy" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "WorkflowInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowTask" (
    "id" TEXT NOT NULL,
    "workflowInstanceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "assignedRole" "RoleType",
    "assignedUserId" TEXT,
    "status" "TaskStatus" NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "actionDetails" JSONB,
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Proposal" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'GENERAL',
    "refType" TEXT,
    "refId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "ProposalStatus" NOT NULL DEFAULT 'OPEN',
    "policyVersion" INTEGER NOT NULL,
    "eligibleRoles" JSONB NOT NULL,
    "quorum" INTEGER NOT NULL,
    "threshold" INTEGER NOT NULL,
    "highImpact" BOOLEAN NOT NULL DEFAULT false,
    "votesFor" INTEGER NOT NULL DEFAULT 0,
    "votesAgainst" INTEGER NOT NULL DEFAULT 0,
    "votesAbstain" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Proposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vote" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "voterId" TEXT NOT NULL,
    "voterRole" "RoleType" NOT NULL,
    "choice" "VoteChoice" NOT NULL,
    "status" "VoteStatus" NOT NULL DEFAULT 'CAST',
    "weight" INTEGER NOT NULL DEFAULT 1,
    "stepUp" BOOLEAN NOT NULL DEFAULT false,
    "castAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Vote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccessGrant" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "status" "AccessStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" TEXT,
    "grantedBy" TEXT,
    "activationCaseId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProofOfLifeCycle" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "testatorId" TEXT NOT NULL,
    "intervalDays" INTEGER NOT NULL DEFAULT 90,
    "status" TEXT NOT NULL DEFAULT 'PAUSED',
    "lastConfirmedAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3) NOT NULL,
    "missedChecksCount" INTEGER NOT NULL DEFAULT 0,
    "lastReminderAt" TIMESTAMP(3),
    "verificationCaseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProofOfLifeCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProofOfLifeCheck" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "channel" TEXT NOT NULL DEFAULT 'EMAIL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProofOfLifeCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivationCase" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "willVersionId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "triggerSource" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ActivationStatus" NOT NULL DEFAULT 'EVIDENCE_PENDING',
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "gracePeriodEndsAt" TIMESTAMP(3),
    "challengeWindowEndsAt" TIMESTAMP(3),
    "challengedBy" TEXT,
    "challengedAt" TIMESTAMP(3),
    "challengeReason" TEXT,
    "proposalId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActivationCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockchainAnchor" (
    "id" TEXT NOT NULL,
    "estateId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "anchorType" TEXT NOT NULL,
    "status" "BlockchainStatus" NOT NULL DEFAULT 'PENDING',
    "documentHash" TEXT NOT NULL,
    "versionRef" TEXT NOT NULL,
    "mode" TEXT,
    "chainId" INTEGER,
    "contractAddress" TEXT,
    "txHash" TEXT,
    "blockNumber" BIGINT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BlockchainAnchor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChainTransaction" (
    "id" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "mode" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "status" "BlockchainStatus" NOT NULL DEFAULT 'PENDING',
    "blockNumber" BIGINT,
    "idempotencyKey" TEXT NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "lastError" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChainTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "estateId" TEXT,
    "actorId" TEXT,
    "eventType" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "previousHash" TEXT NOT NULL,
    "currentHash" TEXT NOT NULL,
    "ipAddress" TEXT,
    "correlationId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "estateId" TEXT,
    "type" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'SYSTEM',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "channel" TEXT NOT NULL DEFAULT 'EMAIL',
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "linkPath" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityEvent" (
    "id" TEXT NOT NULL,
    "severity" "SecuritySeverity" NOT NULL DEFAULT 'LOW',
    "eventType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "userId" TEXT,
    "ipAddress" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "correlationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "UserProfile_userId_key" ON "UserProfile"("userId");

-- CreateIndex
CREATE INDEX "AuthIdentity_userId_idx" ON "AuthIdentity"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthIdentity_provider_providerId_key" ON "AuthIdentity"("provider", "providerId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_refreshTokenHash_key" ON "Session"("refreshTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Session_previousRefreshHash_key" ON "Session"("previousRefreshHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OneTimeToken_tokenHash_key" ON "OneTimeToken"("tokenHash");

-- CreateIndex
CREATE INDEX "OneTimeToken_userId_purpose_idx" ON "OneTimeToken"("userId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "KycVerification_providerReference_key" ON "KycVerification"("providerReference");

-- CreateIndex
CREATE INDEX "KycVerification_userId_idx" ON "KycVerification"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderEvent_providerEventId_key" ON "ProviderEvent"("providerEventId");

-- CreateIndex
CREATE INDEX "Estate_ownerId_idx" ON "Estate"("ownerId");

-- CreateIndex
CREATE INDEX "EstateMembership_userId_idx" ON "EstateMembership"("userId");

-- CreateIndex
CREATE INDEX "EstateMembership_estateId_idx" ON "EstateMembership"("estateId");

-- CreateIndex
CREATE UNIQUE INDEX "EstateMembership_estateId_userId_role_key" ON "EstateMembership"("estateId", "userId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantInvitation_tokenHash_key" ON "ParticipantInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "ParticipantInvitation_estateId_idx" ON "ParticipantInvitation"("estateId");

-- CreateIndex
CREATE INDEX "ParticipantInvitation_email_idx" ON "ParticipantInvitation"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Will_estateId_key" ON "Will"("estateId");

-- CreateIndex
CREATE INDEX "WillVersion_willId_idx" ON "WillVersion"("willId");

-- CreateIndex
CREATE INDEX "WillVersion_estateId_idx" ON "WillVersion"("estateId");

-- CreateIndex
CREATE UNIQUE INDEX "WillVersion_estateId_versionNo_key" ON "WillVersion"("estateId", "versionNo");

-- CreateIndex
CREATE INDEX "WillClause_versionId_idx" ON "WillClause"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "WillClause_versionId_clauseNo_key" ON "WillClause"("versionId", "clauseNo");

-- CreateIndex
CREATE UNIQUE INDEX "Document_objectKey_key" ON "Document"("objectKey");

-- CreateIndex
CREATE INDEX "Document_estateId_createdAt_idx" ON "Document"("estateId", "createdAt");

-- CreateIndex
CREATE INDEX "Document_versionId_idx" ON "Document"("versionId");

-- CreateIndex
CREATE INDEX "Document_activationCaseId_idx" ON "Document"("activationCaseId");

-- CreateIndex
CREATE INDEX "Asset_estateId_createdAt_idx" ON "Asset"("estateId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AssetDocument_assetId_documentId_key" ON "AssetDocument"("assetId", "documentId");

-- CreateIndex
CREATE INDEX "AssetAllocation_beneficiaryId_idx" ON "AssetAllocation"("beneficiaryId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetAllocation_assetId_beneficiaryId_key" ON "AssetAllocation"("assetId", "beneficiaryId");

-- CreateIndex
CREATE INDEX "TransferCase_assetId_idx" ON "TransferCase"("assetId");

-- CreateIndex
CREATE INDEX "TransferCase_estateId_createdAt_idx" ON "TransferCase"("estateId", "createdAt");

-- CreateIndex
CREATE INDEX "Attestation_versionId_idx" ON "Attestation"("versionId");

-- CreateIndex
CREATE INDEX "Attestation_userId_idx" ON "Attestation"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Attestation_versionId_userId_role_key" ON "Attestation"("versionId", "userId", "role");

-- CreateIndex
CREATE INDEX "VerificationCase_estateId_createdAt_idx" ON "VerificationCase"("estateId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkflowPolicy_estateId_idx" ON "WorkflowPolicy"("estateId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowPolicy_estateId_version_key" ON "WorkflowPolicy"("estateId", "version");

-- CreateIndex
CREATE INDEX "WorkflowInstance_estateId_startedAt_idx" ON "WorkflowInstance"("estateId", "startedAt");

-- CreateIndex
CREATE INDEX "WorkflowTask_workflowInstanceId_idx" ON "WorkflowTask"("workflowInstanceId");

-- CreateIndex
CREATE INDEX "WorkflowTask_status_dueAt_idx" ON "WorkflowTask"("status", "dueAt");

-- CreateIndex
CREATE INDEX "Proposal_estateId_createdAt_idx" ON "Proposal"("estateId", "createdAt");

-- CreateIndex
CREATE INDEX "Proposal_status_expiresAt_idx" ON "Proposal"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "Vote_voterId_idx" ON "Vote"("voterId");

-- CreateIndex
CREATE UNIQUE INDEX "Vote_proposalId_voterId_key" ON "Vote"("proposalId", "voterId");

-- CreateIndex
CREATE INDEX "AccessGrant_estateId_idx" ON "AccessGrant"("estateId");

-- CreateIndex
CREATE INDEX "AccessGrant_userId_resourceType_resourceId_idx" ON "AccessGrant"("userId", "resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "AccessGrant_status_expiresAt_idx" ON "AccessGrant"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProofOfLifeCycle_estateId_key" ON "ProofOfLifeCycle"("estateId");

-- CreateIndex
CREATE INDEX "ProofOfLifeCycle_status_nextCheckAt_idx" ON "ProofOfLifeCycle"("status", "nextCheckAt");

-- CreateIndex
CREATE INDEX "ProofOfLifeCheck_cycleId_scheduledAt_idx" ON "ProofOfLifeCheck"("cycleId", "scheduledAt");

-- CreateIndex
CREATE INDEX "ActivationCase_estateId_submittedAt_idx" ON "ActivationCase"("estateId", "submittedAt");

-- CreateIndex
CREATE INDEX "ActivationCase_status_gracePeriodEndsAt_idx" ON "ActivationCase"("status", "gracePeriodEndsAt");

-- CreateIndex
CREATE INDEX "BlockchainAnchor_estateId_idx" ON "BlockchainAnchor"("estateId");

-- CreateIndex
CREATE INDEX "BlockchainAnchor_status_idx" ON "BlockchainAnchor"("status");

-- CreateIndex
CREATE UNIQUE INDEX "BlockchainAnchor_versionId_anchorType_key" ON "BlockchainAnchor"("versionId", "anchorType");

-- CreateIndex
CREATE UNIQUE INDEX "ChainTransaction_txHash_key" ON "ChainTransaction"("txHash");

-- CreateIndex
CREATE INDEX "ChainTransaction_status_idx" ON "ChainTransaction"("status");

-- CreateIndex
CREATE INDEX "ChainTransaction_refType_refId_idx" ON "ChainTransaction"("refType", "refId");

-- CreateIndex
CREATE UNIQUE INDEX "ChainTransaction_idempotencyKey_operationType_key" ON "ChainTransaction"("idempotencyKey", "operationType");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvent_seq_key" ON "AuditEvent"("seq");

-- CreateIndex
CREATE INDEX "AuditEvent_estateId_seq_idx" ON "AuditEvent"("estateId", "seq");

-- CreateIndex
CREATE INDEX "AuditEvent_actorId_idx" ON "AuditEvent"("actorId");

-- CreateIndex
CREATE INDEX "AuditEvent_eventType_idx" ON "AuditEvent"("eventType");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_status_idx" ON "Notification"("status");

-- CreateIndex
CREATE INDEX "SecurityEvent_severity_createdAt_idx" ON "SecurityEvent"("severity", "createdAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_eventType_idx" ON "SecurityEvent"("eventType");

-- CreateIndex
CREATE INDEX "SecurityEvent_userId_idx" ON "SecurityEvent"("userId");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_createdAt_idx" ON "OutboxEvent"("status", "createdAt");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_idempotencyKey_operationType_key" ON "IdempotencyRecord"("idempotencyKey", "operationType");

-- AddForeignKey
ALTER TABLE "UserProfile" ADD CONSTRAINT "UserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthIdentity" ADD CONSTRAINT "AuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OneTimeToken" ADD CONSTRAINT "OneTimeToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KycVerification" ADD CONSTRAINT "KycVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Estate" ADD CONSTRAINT "Estate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EstateMembership" ADD CONSTRAINT "EstateMembership_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EstateMembership" ADD CONSTRAINT "EstateMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParticipantInvitation" ADD CONSTRAINT "ParticipantInvitation_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Will" ADD CONSTRAINT "Will_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WillVersion" ADD CONSTRAINT "WillVersion_willId_fkey" FOREIGN KEY ("willId") REFERENCES "Will"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WillVersion" ADD CONSTRAINT "WillVersion_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WillClause" ADD CONSTRAINT "WillClause_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "WillVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "WillVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_activationCaseId_fkey" FOREIGN KEY ("activationCaseId") REFERENCES "ActivationCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetDocument" ADD CONSTRAINT "AssetDocument_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetDocument" ADD CONSTRAINT "AssetDocument_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetAllocation" ADD CONSTRAINT "AssetAllocation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferCase" ADD CONSTRAINT "TransferCase_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferCase" ADD CONSTRAINT "TransferCase_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attestation" ADD CONSTRAINT "Attestation_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "WillVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attestation" ADD CONSTRAINT "Attestation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationCase" ADD CONSTRAINT "VerificationCase_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowPolicy" ADD CONSTRAINT "WorkflowPolicy_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowInstance" ADD CONSTRAINT "WorkflowInstance_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowTask" ADD CONSTRAINT "WorkflowTask_workflowInstanceId_fkey" FOREIGN KEY ("workflowInstanceId") REFERENCES "WorkflowInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vote" ADD CONSTRAINT "Vote_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "Proposal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vote" ADD CONSTRAINT "Vote_voterId_fkey" FOREIGN KEY ("voterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessGrant" ADD CONSTRAINT "AccessGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProofOfLifeCycle" ADD CONSTRAINT "ProofOfLifeCycle_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProofOfLifeCheck" ADD CONSTRAINT "ProofOfLifeCheck_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ProofOfLifeCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivationCase" ADD CONSTRAINT "ActivationCase_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockchainAnchor" ADD CONSTRAINT "BlockchainAnchor_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockchainAnchor" ADD CONSTRAINT "BlockchainAnchor_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "WillVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_estateId_fkey" FOREIGN KEY ("estateId") REFERENCES "Estate"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────────────────
-- Constraints Prisma cannot express. These are the race-safety backstops:
-- application checks are never the only guard for these invariants.
-- ─────────────────────────────────────────────────────────────────────────

-- Exactly one ACTIVE will version per estate.
CREATE UNIQUE INDEX "WillVersion_one_active_per_estate"
  ON "WillVersion" ("estateId") WHERE "status" = 'ACTIVE';

-- Exactly one active policy version per estate.
CREATE UNIQUE INDEX "WorkflowPolicy_one_active_per_estate"
  ON "WorkflowPolicy" ("estateId") WHERE "isActive";

-- At most one open activation case per estate.
CREATE UNIQUE INDEX "ActivationCase_one_open_per_estate"
  ON "ActivationCase" ("estateId") WHERE "status" NOT IN ('REJECTED', 'CLOSED');

-- At most one open transfer case per asset + beneficiary.
CREATE UNIQUE INDEX "TransferCase_one_open_per_asset_beneficiary"
  ON "TransferCase" ("assetId", "beneficiaryId") WHERE "status" NOT IN ('COMPLETED', 'FAILED');

-- At most one ACTIVE grant per user + resource + scope.
CREATE UNIQUE INDEX "AccessGrant_one_active"
  ON "AccessGrant" ("userId", "resourceType", "resourceId", "scope") WHERE "status" = 'ACTIVE';

-- At most one pending invitation per estate + email + role.
CREATE UNIQUE INDEX "ParticipantInvitation_one_pending"
  ON "ParticipantInvitation" ("estateId", lower("email"), "role") WHERE "status" = 'PENDING';

-- Value checks.
ALTER TABLE "AssetAllocation" ADD CONSTRAINT "AssetAllocation_percentage_range"
  CHECK ("percentage" IS NULL OR ("percentage" > 0 AND "percentage" <= 100));
ALTER TABLE "AssetAllocation" ADD CONSTRAINT "AssetAllocation_fixed_positive"
  CHECK ("fixedAmount" IS NULL OR "fixedAmount" > 0);
ALTER TABLE "AssetAllocation" ADD CONSTRAINT "AssetAllocation_has_share"
  CHECK ("percentage" IS NOT NULL OR "fixedAmount" IS NOT NULL);
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_quorum_threshold"
  CHECK ("quorum" >= 1 AND "threshold" >= 1 AND "threshold" <= "quorum");
ALTER TABLE "Proposal" ADD CONSTRAINT "Proposal_tally_non_negative"
  CHECK ("votesFor" >= 0 AND "votesAgainst" >= 0 AND "votesAbstain" >= 0);
ALTER TABLE "WillVersion" ADD CONSTRAINT "WillVersion_versionNo_positive" CHECK ("versionNo" >= 1);
ALTER TABLE "Document" ADD CONSTRAINT "Document_size_positive" CHECK ("sizeBytes" > 0);
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_valuation_non_negative"
  CHECK ("valuation" IS NULL OR "valuation" >= 0);
-- A physical/legal transfer case can never carry an on-chain transaction.
ALTER TABLE "TransferCase" ADD CONSTRAINT "TransferCase_physical_has_no_tx"
  CHECK ("type" <> 'PHYSICAL_LEGAL' OR ("txHash" IS NULL AND "chainStatus" = 'NOT_REQUESTED'));
-- An anchor is CONFIRMED only with a transaction hash and block number.
ALTER TABLE "BlockchainAnchor" ADD CONSTRAINT "BlockchainAnchor_confirmed_has_tx"
  CHECK ("status" <> 'CONFIRMED' OR ("txHash" IS NOT NULL AND "blockNumber" IS NOT NULL));

-- Finalized will versions are immutable: once sha256 is assigned, the content,
-- hashes and identity columns can never change; only lifecycle status may move.
CREATE FUNCTION will_version_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD."sha256" IS NOT NULL AND (
       NEW."sha256" IS DISTINCT FROM OLD."sha256"
    OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash"
    OR NEW."content"::text IS DISTINCT FROM OLD."content"::text
    OR NEW."versionNo" <> OLD."versionNo"
    OR NEW."willId" <> OLD."willId"
    OR NEW."estateId" <> OLD."estateId"
    OR NEW."finalizedAt" IS DISTINCT FROM OLD."finalizedAt"
  ) THEN
    RAISE EXCEPTION 'finalized will version % is immutable', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER will_version_immutable_update BEFORE UPDATE ON "WillVersion"
  FOR EACH ROW EXECUTE FUNCTION will_version_immutable();

CREATE FUNCTION will_version_no_delete() RETURNS trigger AS $$
BEGIN
  IF OLD."sha256" IS NOT NULL THEN
    RAISE EXCEPTION 'finalized will version % cannot be deleted', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER will_version_immutable_delete BEFORE DELETE ON "WillVersion"
  FOR EACH ROW EXECUTE FUNCTION will_version_no_delete();

-- Clauses of a finalized version are frozen too.
CREATE FUNCTION will_clause_frozen() RETURNS trigger AS $$
DECLARE vid text; finalized boolean;
BEGIN
  vid := COALESCE(NEW."versionId", OLD."versionId");
  SELECT "sha256" IS NOT NULL INTO finalized FROM "WillVersion" WHERE "id" = vid;
  IF finalized THEN
    RAISE EXCEPTION 'clauses of finalized will version % are immutable', vid USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$ LANGUAGE plpgsql;
CREATE TRIGGER will_clause_frozen_write BEFORE INSERT OR UPDATE OR DELETE ON "WillClause"
  FOR EACH ROW EXECUTE FUNCTION will_clause_frozen();

-- The audit trail is append-only.
CREATE FUNCTION audit_event_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_event_no_update BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
