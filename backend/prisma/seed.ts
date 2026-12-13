/**
 * Development seed: a realistic, entirely fictional multi-role scenario.
 * Idempotent: running it twice changes nothing. Never run in production.
 *
 * Demo password for every seeded account: SecureP@ssw0rd!2026
 */
import { PrismaClient, Prisma, RoleType } from '@prisma/client';
import * as argon2 from 'argon2';
import { createHash } from 'crypto';
import { canonicalJson } from '../src/common/crypto.service';
import { DEFAULT_POLICY } from '../src/modules/workflows/policy';

const prisma = new PrismaClient();
export const DEMO_PASSWORD = 'SecureP@ssw0rd!2026';
const DAY = 24 * 60 * 60 * 1000;

const USERS = [
  { email: 'admin@decentrawill.org', fullName: 'Meera Nair (Platform Admin)', admin: true },
  { email: 'testator@decentrawill.org', fullName: 'Rajesh Sharma' },
  { email: 'advocate@lawfirm.com', fullName: 'Adv. Kavita Deshmukh' },
  { email: 'witness1@example.com', fullName: 'Dr. Vikram Iyer' },
  { email: 'witness2@example.com', fullName: 'Ananya Kulkarni' },
  { email: 'executor@trustee.org', fullName: 'Suresh Menon' },
  { email: 'beneficiary1@family.org', fullName: 'Priya Sharma' },
  { email: 'beneficiary2@family.org', fullName: 'Aarav Sharma' },
];

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
  console.log('Seeding DecentraWill demo data...');

  const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });
  const ids = new Map<string, string>();
  for (const u of USERS) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        email: u.email,
        passwordHash,
        status: 'ACTIVE',
        emailVerified: true,
        isPlatformAdmin: !!u.admin,
        profile: { create: { fullName: u.fullName, kycStatus: 'VERIFIED', kycReference: `seed_${u.email.split('@')[0]}`, kycVerifiedAt: new Date() } },
      },
    });
    ids.set(u.email, user.id);
  }
  const id = (email: string) => ids.get(email)!;
  const testator = id('testator@decentrawill.org');

  const ESTATE_NAME = 'The Sharma Family Estate';
  if (await prisma.estate.findFirst({ where: { ownerId: testator, name: ESTATE_NAME } })) {
    console.log('Demo estate already exists - nothing to do.');
    return;
  }

  const estate = await prisma.estate.create({
    data: { name: ESTATE_NAME, description: 'Family estate covering the Bengaluru residence, investment accounts and a small digital-asset holding.', ownerId: testator },
  });

  const members: [string, RoleType][] = [
    ['testator@decentrawill.org', 'TESTATOR'],
    ['advocate@lawfirm.com', 'ADVOCATE'],
    ['witness1@example.com', 'WITNESS'],
    ['witness2@example.com', 'WITNESS'],
    ['executor@trustee.org', 'EXECUTOR'],
    ['beneficiary1@family.org', 'BENEFICIARY'],
    ['beneficiary2@family.org', 'BENEFICIARY'],
  ];
  await prisma.estateMembership.createMany({ data: members.map(([email, role]) => ({ estateId: estate.id, userId: id(email), role })) });

  await prisma.workflowPolicy.create({ data: { estateId: estate.id, version: 1, rules: DEFAULT_POLICY as unknown as Prisma.InputJsonValue, createdBy: testator } });
  await prisma.proofOfLifeCycle.create({ data: { estateId: estate.id, testatorId: testator, intervalDays: DEFAULT_POLICY.proofOfLifeDays, nextCheckAt: new Date(Date.now() + DEFAULT_POLICY.proofOfLifeDays * DAY) } });

  const will = await prisma.will.create({ data: { estateId: estate.id, title: 'Last Will and Testament of Rajesh Sharma', mode: 'COLLABORATIVE', createdBy: testator } });
  const content = {
    testator: { fullName: 'Rajesh Sharma', residence: '14 Gulmohar Enclave, Indiranagar, Bengaluru' },
    family: [{ name: 'Priya Sharma', relationship: 'Daughter' }, { name: 'Aarav Sharma', relationship: 'Son' }],
    beneficiaries: [{ userId: id('beneficiary1@family.org'), name: 'Priya Sharma' }, { userId: id('beneficiary2@family.org'), name: 'Aarav Sharma' }],
    executors: [{ userId: id('executor@trustee.org'), name: 'Suresh Menon' }],
    specialInstructions: 'Family photographs are to be shared equally.',
  };
  const clauses = [
    { clauseNo: 1, title: 'Revocation', content: 'I revoke all former wills and testamentary dispositions made by me.', metadata: {} },
    { clauseNo: 2, title: 'Appointment of Executor', content: 'I appoint Suresh Menon as the executor of this will.', metadata: {} },
    { clauseNo: 3, title: 'Distribution of the Bengaluru Residence', content: 'I give the Bengaluru residence at 14 Gulmohar Enclave to my children Priya and Aarav in equal shares.', metadata: {} },
    { clauseNo: 4, title: 'Residuary Estate', content: 'I give the residue of my estate to my children in the shares recorded in the asset allocations.', metadata: {} },
  ];
  // Same canonical form as WillsService.contentHash.
  const contentHash = createHash('sha256').update(canonicalJson({ estateId: estate.id, willId: will.id, versionNo: 1, content, clauses })).digest('hex');
  await prisma.willVersion.create({
    data: { willId: will.id, estateId: estate.id, versionNo: 1, content, contentHash, createdBy: testator, changeSummary: 'Initial draft', clauses: { create: clauses } },
  });

  const b1 = id('beneficiary1@family.org');
  const b2 = id('beneficiary2@family.org');
  const assets = [
    { label: 'Bungalow, 14 Gulmohar Enclave, Bengaluru', category: 'REAL_ESTATE', valuation: 620000, details: { ownership: 'Sole owner', constraints: 'Title transfer requires probate' }, split: [50, 50] },
    { label: 'Bharath Finvest investment account', category: 'INVESTMENT', valuation: 185000, details: { institution: 'Bharath Finvest (fictional)' }, split: [60, 40] },
    { label: 'Ether holding', category: 'CRYPTOCURRENCY', valuation: 12000, isDigital: true, tokenStandard: 'NATIVE_ETH', chainId: 11155111, details: { note: 'Held in the estate escrow contract' }, split: [100, 0] },
  ];
  for (const a of assets) {
    const { split, ...data } = a;
    const asset = await prisma.asset.create({ data: { ...data, estateId: estate.id, currency: 'USD', createdBy: testator } });
    await prisma.assetAllocation.createMany({
      data: [
        { assetId: asset.id, beneficiaryId: b1, percentage: split[0] },
        ...(split[1] > 0 ? [{ assetId: asset.id, beneficiaryId: b2, percentage: split[1] }] : []),
      ],
    });
  }

  await prisma.notification.createMany({
    data: [
      { userId: testator, estateId: estate.id, type: 'WELCOME', category: 'SYSTEM', subject: 'Your estate is set up', message: 'Continue your will draft, then submit it for verification.', linkPath: '/testator/will/builder', dedupeKey: `seed-welcome:${testator}`, status: 'SENT', sentAt: new Date() },
      { userId: id('advocate@lawfirm.com'), estateId: estate.id, type: 'INVITATION_ACCEPTED', category: 'SYSTEM', subject: 'You are the advocate for an estate', message: 'A will draft will be sent to you for review.', linkPath: '/advocate', dedupeKey: `seed-welcome:${id('advocate@lawfirm.com')}`, status: 'SENT', sentAt: new Date() },
    ],
  });

  console.log(`Seeded estate "${ESTATE_NAME}" with ${members.length} participants, 1 will draft and ${assets.length} assets.`);
  console.log(`Demo password for all accounts: ${DEMO_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
