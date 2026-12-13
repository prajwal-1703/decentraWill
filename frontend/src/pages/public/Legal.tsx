import { useEffect } from 'react';
import { Link } from 'react-router-dom';

const PAGES: Record<string, { title: string; body: string[] }> = {
  about: {
    title: 'About DecentraWill',
    body: [
      'DecentraWill is a secure digital trust, verification, asset-management, governance and inheritance-coordination platform built around the traditional will-making process.',
      'The traditional legal will remains the underlying legal artifact. DecentraWill does not replace courts, probate, advocates, lawyers or legally required witnesses; it does not determine death; and it does not transfer legally regulated physical assets.',
      'What it adds: an encrypted document vault, version-specific attestations, deterministic SHA-256 integrity, optional blockchain proofs that contain no personal data, policy-driven workflows, governance, proof-of-life reminders and scoped, time-limited release of information to beneficiaries.',
    ],
  },
  terms: {
    title: 'Terms of use',
    body: [
      'This is a template for the operator of a DecentraWill deployment. Replace it with terms reviewed by qualified counsel in your jurisdiction before offering the service.',
      'The service coordinates and preserves information. It does not provide legal advice, and nothing on the platform establishes the legal validity of a will, a death or a transfer of ownership.',
      'You are responsible for the accuracy of the information you provide and for following the legal formalities that apply to your will.',
    ],
  },
  privacy: {
    title: 'Privacy notice',
    body: [
      'This is a template for the operator of a DecentraWill deployment. Replace it with a notice that reflects your processing and jurisdiction.',
      'Documents are encrypted before storage with a per-document key. Only hashes are written to a blockchain; no will content or personal data is placed on-chain.',
      'Access to estate information is limited to participants of that estate according to their role, the workflow state and explicit, time-limited release grants. Every sensitive access is recorded in a tamper-evident audit trail.',
    ],
  },
};

export default function Legal({ page }: { page: keyof typeof PAGES }) {
  const { title, body } = PAGES[page];
  useEffect(() => {
    document.title = `${title} · DecentraWill`;
  }, [title]);
  return (
    <div className="min-h-screen bg-[#0B0D11] px-4 py-16 text-zinc-100">
      <article className="mx-auto max-w-2xl">
        <Link to="/" className="text-xs text-zinc-500 hover:text-white">
          ← DecentraWill
        </Link>
        <h1 className="mt-4 font-serif text-4xl text-white">{title}</h1>
        {body.map((p) => (
          <p key={p} className="mt-5 text-sm leading-relaxed text-zinc-300">
            {p}
          </p>
        ))}
      </article>
    </div>
  );
}
