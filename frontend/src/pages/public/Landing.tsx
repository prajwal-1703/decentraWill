import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown, FileCheck, Fingerprint, Gavel, HeartPulse, KeyRound, Link2, Lock, Scale, Shield, Users, Vote } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { homeFor } from '../../ui/Shell';

const STEPS = ['Account', 'Identity', 'Estate', 'Will', 'Advocate review', 'Witness attestation', 'Finalization', 'SHA-256 + blockchain proof', 'Proof of life', 'Activation & evidence', 'Grace / challenge', 'Governance', 'Controlled release', 'Executor coordination', 'Beneficiary receipt', 'Closure'];

const FEATURES = [
  { icon: Lock, title: 'Encrypted document vault', text: 'Each document is scanned, hashed and encrypted with its own key (AES-256-GCM envelope encryption) before storage. Downloads are authorised, integrity-checked and audited.' },
  { icon: Fingerprint, title: 'Verification', text: 'Identity verification, advocate acknowledgement and witness attestations are recorded against one specific version and its content hash, never "any future version".' },
  { icon: FileCheck, title: 'Immutable versions', text: 'Finalizing freezes a version and assigns its SHA-256. Changes always create a new version; history is preserved and earlier versions are marked superseded.' },
  { icon: Link2, title: 'Blockchain integrity proof', text: 'Only a hash is anchored on Ethereum. No will content or personal data ever goes on-chain. Proof status is shown as pending until the network confirms it.' },
  { icon: HeartPulse, title: 'Proof of life', text: 'Periodic check-ins with reminders. A missed check-in starts a verification inquiry with trusted participants. It never establishes death on its own.' },
  { icon: Vote, title: 'Governance', text: 'Authorised estate participants approve activation and digital transfers under quorum and threshold rules you set. Votes authorise a workflow step; they are not a legal ruling.' },
  { icon: KeyRound, title: 'Controlled release', text: 'After evidence, a grace period and approval, each beneficiary receives time-limited access to exactly what the will allocates to them, and nothing else.' },
  { icon: Gavel, title: 'Executor coordination', text: 'Property, bank accounts and other regulated assets get transfer cases tracked through the external legal process. Only supported blockchain-native assets move on-chain.' },
];

const ROLES = [
  ['Testator', 'Creates the estate and will, chooses participants and rules.'],
  ['Advocate', 'Reviews drafts, acknowledges versions, verifies activation evidence.'],
  ['Witness', 'Verifies identity and attests one specific version.'],
  ['Executor', 'Requests activation, coordinates release and transfers.'],
  ['Beneficiary', 'Receives only what is released to them; may vote if the policy allows.'],
];

const FAQ = [
  ['Does DecentraWill replace courts, probate or lawyers?', 'No. The traditional legal will remains the authoritative document. DecentraWill adds secure coordination, evidence, integrity and controlled access around it. Probate, succession law, advocates and legally required witnesses remain essential.'],
  ['Does a blockchain record make my will legally valid?', 'No. The blockchain record proves that a specific version existed with a specific hash at a point in time. Legal validity is determined by applicable law and the required legal formalities.'],
  ['What happens if I miss a proof-of-life check-in?', 'You receive reminders, then your trusted participants are asked to verify that you are well. Nothing is released and no activation starts because of inactivity. Activation always requires a person to submit evidence, verification and a grace period during which you can stop it.'],
  ['Can beneficiaries see my will or each other\'s shares?', 'Not before an authorised release, and afterwards only the resources allocated to them. A beneficiary never sees another beneficiary\'s private information.'],
  ['Can platform administrators read my documents?', 'Not in routine operation. Exceptional access requires a stated reason and re-verification, is permanently recorded in your audit trail, and you are notified.'],
];

export default function Landing() {
  const { status, role } = useAuth();
  const [faq, setFaq] = useState<number | null>(0);
  const cta = status === 'authenticated' ? { to: homeFor(role), text: 'Open your workspace' } : { to: '/register', text: 'Create an account' };

  return (
    <div className="min-h-screen bg-[#0B0D11] text-zinc-100">
      <nav className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-[#1C212B] bg-[#0B0D11]/95 px-4 backdrop-blur lg:px-12" aria-label="Site">
        <Link to="/" className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-900/40 font-serif text-sm text-white">DW</span>
          <span className="font-serif text-lg text-white">DecentraWill</span>
        </Link>
        <div className="hidden gap-6 text-sm text-zinc-400 md:flex">
          <a href="#how-it-works" className="hover:text-white">How it works</a>
          <a href="#security" className="hover:text-white">Security</a>
          <a href="#faq" className="hover:text-white">FAQ</a>
          <Link to="/about" className="hover:text-white">About</Link>
        </div>
        <div className="flex gap-2">
          {status !== 'authenticated' && (
            <Link to="/login" className="whitespace-nowrap rounded-lg px-2 py-2 text-sm text-zinc-300 hover:text-white sm:px-3">
              Sign in
            </Link>
          )}
          <Link to={cta.to} className="whitespace-nowrap rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-500">
            <span className="sm:hidden">{status === 'authenticated' ? 'Open' : 'Sign up'}</span>
            <span className="hidden sm:inline">{cta.text}</span>
          </Link>
        </div>
      </nav>

      <header className="mx-auto max-w-5xl px-4 pb-16 pt-20 text-center">
        <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-emerald-800/60 bg-emerald-950/40 px-3 py-1 text-xs text-emerald-300">
          <Shield className="h-3.5 w-3.5" aria-hidden /> Secure digital trust, verification &amp; inheritance coordination
        </p>
        <h1 className="font-serif text-4xl leading-tight text-white sm:text-6xl">Secure the continuity of your will.</h1>
        <p className="mx-auto mt-5 max-w-2xl text-base text-zinc-400 sm:text-lg">DecentraWill adds a secure, auditable digital trust layer around the traditional will and inheritance process.</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link to={cta.to} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-3 text-sm font-medium text-white hover:bg-emerald-500">
            {cta.text} <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          <a href="#how-it-works" className="rounded-lg border border-zinc-700 px-5 py-3 text-sm text-zinc-200 hover:bg-zinc-900">
            See how it works
          </a>
        </div>
        <p className="mx-auto mt-8 max-w-2xl text-xs text-zinc-500">The traditional legal will remains the authoritative document. DecentraWill does not replace courts, probate, advocates or legally required witnesses, and never determines death.</p>
      </header>

      <section id="how-it-works" className="border-y border-[#1C212B] bg-[#0F1115] px-4 py-16">
        <div className="mx-auto max-w-5xl">
          <h2 className="font-serif text-3xl text-white">How DecentraWill works</h2>
          <p className="mt-2 max-w-2xl text-sm text-zinc-400">Every step has a visible status, an accountable person and an audit record.</p>
          <ol className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {STEPS.map((s, i) => (
              <li key={s} className="rounded-lg border border-[#232936] bg-[#15181F] p-3 text-sm">
                <span className="font-mono text-xs text-emerald-400">{String(i + 1).padStart(2, '0')}</span>
                <p className="mt-1 text-zinc-200">{s}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="security" className="mx-auto max-w-5xl px-4 py-16">
        <h2 className="font-serif text-3xl text-white">Traditional will + digital trust layer</h2>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <article key={f.title} className="rounded-xl border border-[#232936] bg-[#15181F] p-5">
              <f.icon className="h-5 w-5 text-emerald-400" aria-hidden />
              <h3 className="mt-3 font-medium text-white">{f.title}</h3>
              <p className="mt-1 text-sm text-zinc-400">{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="border-y border-[#1C212B] bg-[#0F1115] px-4 py-16">
        <div className="mx-auto max-w-5xl">
          <h2 className="font-serif text-3xl text-white">One account, many roles</h2>
          <p className="mt-2 text-sm text-zinc-400">The same person can be a testator in one estate and an executor in another. Access is always scoped to the estate and role.</p>
          <div className="mt-8 grid gap-3 sm:grid-cols-5">
            {ROLES.map(([r, t]) => (
              <div key={r} className="rounded-lg border border-[#232936] bg-[#15181F] p-4">
                <Users className="h-4 w-4 text-gold-500" aria-hidden />
                <p className="mt-2 text-sm font-medium text-white">{r}</p>
                <p className="mt-1 text-xs text-zinc-400">{t}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="faq" className="mx-auto max-w-3xl px-4 py-16">
        <h2 className="font-serif text-3xl text-white">Questions</h2>
        <div className="mt-6 divide-y divide-[#232936] rounded-xl border border-[#232936]">
          {FAQ.map(([q, a], i) => (
            <div key={q}>
              <button className="flex w-full items-center justify-between gap-4 px-4 py-4 text-left text-sm font-medium text-zinc-100" aria-expanded={faq === i} onClick={() => setFaq(faq === i ? null : i)}>
                {q}
                <ChevronDown className={`h-4 w-4 shrink-0 transition ${faq === i ? 'rotate-180' : ''}`} aria-hidden />
              </button>
              {faq === i && <p className="px-4 pb-4 text-sm text-zinc-400">{a}</p>}
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-[#1C212B] bg-[#0F1115] px-4 py-14">
        <div className="mx-auto flex max-w-5xl flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <Scale className="mt-1 h-5 w-5 shrink-0 text-gold-500" aria-hidden />
            <p className="max-w-2xl text-sm text-zinc-400">This platform supports the preservation, verification and coordination of your will and inheritance workflow. Legal validity remains subject to applicable law and required professional and legal processes.</p>
          </div>
          <Link to={cta.to} className="rounded-lg bg-emerald-600 px-5 py-3 text-sm font-medium text-white hover:bg-emerald-500">
            {cta.text}
          </Link>
        </div>
      </section>

      <footer className="flex flex-wrap justify-between gap-4 px-4 py-6 text-xs text-zinc-500 lg:px-12">
        <span>© {new Date().getFullYear()} DecentraWill</span>
        <span className="flex gap-4">
          <Link to="/about">About</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </span>
      </footer>
    </div>
  );
}
