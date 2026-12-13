import * as path from 'path';

// Development-only defaults. In production every secret below must be supplied
// through the environment (or a secrets manager) or the process refuses to boot.
const DEV = {
  jwtAccess: 'dev-only-access-secret-change-me-0000000000000000',
  jwtRefresh: 'dev-only-refresh-secret-change-me-000000000000000',
  jwtStepUp: 'dev-only-step-up-secret-change-me-000000000000000',
  masterKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  kycWebhookSecret: 'dev-only-kyc-webhook-secret',
  esignWebhookSecret: 'dev-only-esign-webhook-secret',
};

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number`);
  return n;
}

function secret(name: string, devDefault: string, production: boolean): string {
  const value = process.env[name];
  if (production && (!value || value === devDefault)) {
    throw new Error(`Environment variable ${name} must be set to a non-default value in production`);
  }
  return value || devDefault;
}

export function loadConfig() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const production = nodeEnv === 'production';

  const masterKey = secret('MASTER_ENCRYPTION_KEY', DEV.masterKey, production);
  if (!/^[0-9a-fA-F]{64}$/.test(masterKey)) {
    throw new Error('MASTER_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
  }

  const blockchainMode = (process.env.BLOCKCHAIN_MODE || 'simulated') as 'live' | 'simulated';
  if (!['live', 'simulated'].includes(blockchainMode)) {
    throw new Error('BLOCKCHAIN_MODE must be "live" or "simulated"');
  }

  return {
    nodeEnv,
    production,
    port: int('PORT', 4000),
    appUrl: process.env.APP_URL || 'http://localhost:4000',
    webUrl: process.env.WEB_URL || 'http://localhost:3000',
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    redisUrl: process.env.REDIS_URL || 'redis://localhost:6380',
    queuePrefix: process.env.QUEUE_PREFIX || 'dw',
    // The API process also runs the workers unless this is "false" (the
    // docker-compose deployment runs a dedicated worker container instead).
    workersInApi: process.env.WORKERS_IN_API !== 'false',
    jwt: {
      accessSecret: secret('JWT_ACCESS_SECRET', DEV.jwtAccess, production),
      refreshSecret: secret('JWT_REFRESH_SECRET', DEV.jwtRefresh, production),
      stepUpSecret: secret('JWT_STEP_UP_SECRET', DEV.jwtStepUp, production),
      accessTtlSec: int('JWT_ACCESS_TTL_SECONDS', 15 * 60),
      refreshTtlSec: int('JWT_REFRESH_TTL_SECONDS', 7 * 24 * 60 * 60),
      stepUpTtlSec: int('STEP_UP_TTL_SECONDS', 10 * 60),
    },
    security: {
      maxFailedLogins: int('MAX_FAILED_LOGINS', 5),
      lockoutMinutes: int('LOCKOUT_MINUTES', 15),
      rateLimitPerMinute: int('RATE_LIMIT_PER_MINUTE', 300),
      authRateLimitPerMinute: int('AUTH_RATE_LIMIT_PER_MINUTE', 20),
      invitationTtlHours: int('INVITATION_TTL_HOURS', 72),
    },
    encryption: {
      keyProvider: process.env.KEY_PROVIDER || 'development', // development | kms
      masterKey,
      kmsKeyId: process.env.KMS_KEY_ID || '',
      kmsRegion: process.env.KMS_REGION || process.env.AWS_REGION || 'us-east-1',
      kmsEndpoint: process.env.KMS_ENDPOINT || '', // e.g. LocalStack
    },
    storage: {
      provider: process.env.STORAGE_PROVIDER || 'local', // local | s3
      localDir: process.env.STORAGE_LOCAL_DIR || path.join(process.cwd(), 'storage_vault'),
      maxUploadBytes: int('MAX_UPLOAD_BYTES', 25 * 1024 * 1024),
      s3: {
        endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
        region: process.env.S3_REGION || 'us-east-1',
        accessKey: process.env.S3_ACCESS_KEY || 'minioadmin',
        secretKey: process.env.S3_SECRET_KEY || 'minioadmin',
        bucket: process.env.S3_BUCKET || 'decentrawill-vault',
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
      },
    },
    // Optional encrypted-artifact mirror. "none" (default) or "kubo".
    ipfs: {
      provider: process.env.IPFS_PROVIDER || 'none',
      apiUrl: process.env.IPFS_API_URL || 'http://127.0.0.1:5001',
    },
    blockchain: {
      mode: blockchainMode,
      rpcUrl: process.env.BLOCKCHAIN_RPC_URL || 'http://127.0.0.1:8545',
      chainId: int('BLOCKCHAIN_CHAIN_ID', 11155111),
      signerKey: process.env.BLOCKCHAIN_SIGNER_KEY || '',
      confirmations: int('BLOCKCHAIN_CONFIRMATIONS', 1),
      // A submitted transaction unseen by the node for this long is escalated
      // to RECONCILIATION_REQUIRED instead of waiting forever.
      missingTxTimeoutSec: int('BLOCKCHAIN_MISSING_TX_TIMEOUT_SECONDS', 600),
      maxAttempts: int('BLOCKCHAIN_MAX_ATTEMPTS', 5),
      // Block the contracts were deployed at; bounds event-log lookups.
      deployBlock: int('BLOCKCHAIN_DEPLOY_BLOCK', 0),
      contracts: {
        willRegistry: process.env.CONTRACT_WILL_REGISTRY || '',
        integrityAnchor: process.env.CONTRACT_INTEGRITY_ANCHOR || '',
        attestationRegistry: process.env.CONTRACT_ATTESTATION_REGISTRY || '',
        assetRegistry: process.env.CONTRACT_ASSET_REGISTRY || '',
        governanceRegistry: process.env.CONTRACT_GOVERNANCE_REGISTRY || '',
        assetTransferManager: process.env.CONTRACT_ASSET_TRANSFER_MANAGER || '',
      },
    },
    // Passkeys: the relying-party id is the site's registrable domain; origins are where the SPA is served.
    webauthn: {
      rpId: process.env.WEBAUTHN_RP_ID || new URL(process.env.WEB_URL || 'http://localhost:3000').hostname,
      rpName: process.env.WEBAUTHN_RP_NAME || 'DecentraWill',
      origins: (process.env.WEBAUTHN_ORIGINS || process.env.WEB_URL || 'http://localhost:3000').split(',').map((o) => o.trim()),
    },
    // Generic OpenID Connect sign-in (Google, Microsoft, Auth0, Keycloak, ...). Disabled unless an issuer is set.
    oidc: {
      name: process.env.OIDC_PROVIDER_NAME || 'Single sign-on',
      issuer: process.env.OIDC_ISSUER || '',
      clientId: process.env.OIDC_CLIENT_ID || '',
      clientSecret: process.env.OIDC_CLIENT_SECRET || '',
      scope: process.env.OIDC_SCOPE || 'openid email profile',
    },
    providers: {
      kyc: process.env.KYC_PROVIDER || 'mock',
      kycWebhookSecret: secret('KYC_WEBHOOK_SECRET', DEV.kycWebhookSecret, production),
      esign: process.env.ESIGN_PROVIDER || 'mock',
      esignWebhookSecret: secret('ESIGN_WEBHOOK_SECRET', DEV.esignWebhookSecret, production),
      notification: process.env.NOTIFICATION_PROVIDER || ((process.env.SMTP_USER || process.env.EMAIL_USER) && (process.env.SMTP_PASS || process.env.EMAIL_PASS) ? 'smtp' : 'mock'),
      malwareScanner: process.env.MALWARE_SCANNER || 'mock',
    },
    smtp: {
      host: process.env.SMTP_HOST || (process.env.EMAIL_USER ? 'smtp.gmail.com' : ''),
      port: int('SMTP_PORT', 465),
      secure: process.env.SMTP_SECURE !== 'false',
      user: process.env.SMTP_USER || process.env.EMAIL_USER || '',
      pass: process.env.SMTP_PASS || process.env.EMAIL_PASS || '',
      from: process.env.SMTP_FROM || process.env.SMTP_USER || process.env.EMAIL_USER || 'no-reply@decentrawill.org',
    },
    otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '',
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;

// Read once at startup. Tests that need different values set process.env
// before importing application modules.
export const config: AppConfig = loadConfig();
