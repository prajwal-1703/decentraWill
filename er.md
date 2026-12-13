erDiagram
    %% --- IDENTITY & ACCESS ---
    User ||--o| UserProfile : "has profile"
    User ||--o{ AuthIdentity : "authenticates via"
    User ||--o{ Session : "maintains"
    User ||--o{ Estate : "owns"

    %% --- ESTATE & COLLABORATION ---
    Estate ||--o{ EstateMembership : "memberships"
    Estate ||--o{ ParticipantInvitation : "invitations"
    Estate ||--o{ AccessGrant : "access grants"

    %% --- WILL & LEGAL SPECIFICATION ---
    Estate ||--o{ Will : "contains"
    Will ||--o{ WillVersion : "revisions"
    WillVersion ||--o{ WillClause : "clauses"
    WillVersion ||--o{ Attestation : "signatures"
    WillVersion ||--o{ BlockchainAnchor : "anchors"

    %% --- ASSET MANAGEMENT & DISTRIBUTION ---
    Estate ||--o{ Asset : "owns"
    Asset ||--o{ AssetAllocation : "allocates"
    Asset ||--o{ TransferCase : "transfers"
    Asset ||--o{ AssetDocument : "links"
    Document ||--o{ AssetDocument : "attached to"
    Estate ||--o{ Document : "stores"

    %% --- WORKFLOW & GOVERNANCE ---
    Estate ||--o{ WorkflowPolicy : "rules"
    Estate ||--o{ WorkflowInstance : "executes"
    WorkflowInstance ||--o{ WorkflowTask : "tasks"
    Estate ||--o{ Proposal : "deliberates"
    Proposal ||--o{ Vote : "tallies"

    %% --- LIFECYCLE & ACTIVATION ---
    Estate ||--o{ ProofOfLifeCycle : "monitors"
    ProofOfLifeCycle ||--o{ ProofOfLifeCheck : "checks"
    Estate ||--o{ ActivationCase : "triggers"

    User {
        string id PK
        string email UK
        string status
        boolean emailVerified
    }

    UserProfile {
        string id PK
        string userId FK
        string fullName
        string kycStatus
    }

    AuthIdentity {
        string id PK
        string userId FK
        string provider
        string walletAddress
    }

    Session {
        string id PK
        string userId FK
        string token UK
        datetime expiresAt
        boolean isRevoked
    }

    Estate {
        string id PK
        string ownerId FK
        string name
        string status
    }

    EstateMembership {
        string id PK
        string estateId FK
        string userId FK
        string role
        string status
    }

    ParticipantInvitation {
        string id PK
        string estateId FK
        string email
        string role
        boolean isAccepted
    }

    Will {
        string id PK
        string estateId FK
        string title
        string mode
        string status
    }

    WillVersion {
        string id PK
        string willId FK
        string estateId FK
        int versionNo
        string status
        string sha256
    }

    WillClause {
        string id PK
        string versionId FK
        int clauseNo
        string title
        string content
    }

    Attestation {
        string id PK
        string versionId FK
        string userId FK
        string role
        string status
    }

    BlockchainAnchor {
        string id PK
        string estateId FK
        string versionId FK
        string anchorType
        string status
        string txHash
    }

    Document {
        string id PK
        string estateId FK
        string versionId FK
        string originalName
        string mimeType
        string sha256
        string status
    }

    Asset {
        string id PK
        string estateId FK
        string label
        string category
        decimal valuation
        boolean isDigital
    }

    AssetAllocation {
        string id PK
        string assetId FK
        string beneficiaryId FK
        decimal percentage
        decimal fixedAmount
    }

    AssetDocument {
        string id PK
        string assetId FK
        string documentId FK
    }

    TransferCase {
        string id PK
        string assetId FK
        string estateId FK
        string type
        string status
        string beneficiaryId FK
    }

    WorkflowPolicy {
        string id PK
        string estateId FK
        int quorum
        int threshold
        int gracePeriodDays
        int proofOfLifeDays
    }

    WorkflowInstance {
        string id PK
        string estateId FK
        string type
        string state
    }

    WorkflowTask {
        string id PK
        string workflowInstanceId FK
        string title
        string type
        string status
    }

    Proposal {
        string id PK
        string estateId FK
        string title
        string status
        int quorum
        int threshold
    }

    Vote {
        string id PK
        string proposalId FK
        string voterId FK
        string choice
        string status
    }

    ProofOfLifeCycle {
        string id PK
        string estateId FK
        string testatorId FK
        int intervalDays
        string status
    }

    ProofOfLifeCheck {
        string id PK
        string cycleId FK
        string status
        datetime scheduledAt
    }

    ActivationCase {
        string id PK
        string estateId FK
        string requesterId FK
        string status
    }

    AccessGrant {
        string id PK
        string estateId FK
        string userId FK
        string resourceType
        string scope
        string status
    }
