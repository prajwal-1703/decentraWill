export type Role = 'TESTATOR' | 'ADVOCATE' | 'WITNESS' | 'EXECUTOR' | 'BENEFICIARY' | 'ADMIN';

export interface Me {
  id: string;
  email: string;
  emailVerified: boolean;
  status: string;
  isPlatformAdmin: boolean;
  profile: { fullName: string | null; phone: string | null; phoneVerified: boolean; address: string | null; intendedRole?: Role | null };
  kyc: { status: string; verifiedAt: string | null };
  wallets: { address: string; verifiedAt: string | null }[];
  linkedAccounts: { provider: string; linkedAt: string | null }[];
  security: { totpEnabled: boolean; recoveryCodesRemaining: number; passkeys: number; signingKeys?: number; phoneVerified: boolean };
  memberships: { estateId: string; estateName: string; estateStatus: string; role: Role; joinedAt: string }[];
  roles: Role[];
}

export interface EstateSummary {
  id: string;
  name: string;
  description: string | null;
  status: string;
  isOwner: boolean;
  roles: Role[];
  will: { id: string; title: string; status: string } | null;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** POST /auth/login and the other first factors: tokens, or a second step. */
export type LoginResult = { accessToken: string; refreshToken: string; user: Me } | { mfaRequired: true; mfaToken: string; methods: string[] };
