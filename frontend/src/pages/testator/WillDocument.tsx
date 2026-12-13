import { label, dateTime } from '../../lib/format';
import { Hash, StatusBadge } from '../../ui';

/** Document-like, read-only presentation of a will version. */
export function WillDocument({ version }: { version: any }) {
  const c = version.content ?? {};
  const people = (title: string, list?: any[]) =>
    list?.length ? (
      <section className="mt-6">
        <h3 className="font-serif text-lg text-zinc-900">{title}</h3>
        <ul className="mt-2 list-disc pl-6 text-sm text-zinc-700">
          {list.map((p, i) => (
            <li key={i}>
              {p.name || 'Unnamed'}
              {p.relationship ? `, ${p.relationship}` : ''}
            </li>
          ))}
        </ul>
      </section>
    ) : null;
  return (
    <article className="rounded-lg bg-[#F8F7F3] p-6 text-zinc-900 sm:p-10" aria-label="Will preview">
      <header className="border-b border-zinc-300 pb-4 text-center">
        <h2 className="font-serif text-2xl">{version.will?.title}</h2>
        <p className="mt-1 text-xs text-zinc-600">
          Version {version.versionNo} · {label(version.status)} · created {dateTime(version.createdAt)} · updated {dateTime(version.updatedAt)}
        </p>
      </header>
      {c.testator?.fullName && (
        <p className="mt-6 text-sm leading-relaxed">
          I, <strong>{c.testator.fullName}</strong>
          {c.testator.residence ? `, of ${c.testator.residence}` : ''}, declare this to be my will.
        </p>
      )}
      {people('Family', c.family)}
      {people('Beneficiaries', c.beneficiaries)}
      {people('Executors', c.executors)}
      {c.distribution && (
        <section className="mt-6">
          <h3 className="font-serif text-lg">Distribution</h3>
          <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">{c.distribution}</p>
        </section>
      )}
      {version.clauses?.length > 0 && (
        <section className="mt-6 space-y-4">
          {version.clauses.map((cl: any, i: number) => (
            <div key={i}>
              <h3 className="font-serif text-base">
                {i + 1}. {cl.title}
              </h3>
              <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-700">{cl.content}</p>
            </div>
          ))}
        </section>
      )}
      {c.specialInstructions && (
        <section className="mt-6">
          <h3 className="font-serif text-lg">Special instructions</h3>
          <p className="mt-2 whitespace-pre-wrap text-sm text-zinc-700">{c.specialInstructions}</p>
        </section>
      )}
      <footer className="mt-8 space-y-1 border-t border-zinc-300 pt-4 text-xs text-zinc-600">
        {version.contentHash && <p>Content hash: <span className="break-all font-mono">{version.contentHash}</span></p>}
        {version.sha256 && <p>Finalized SHA-256: <span className="break-all font-mono">{version.sha256}</span></p>}
        {version.attestations?.length > 0 && <p>Attestations: {version.attestations.filter((a: any) => a.status === 'ACCEPTED').length} accepted</p>}
        <p>This preview supports, and does not replace, the signed legal will.</p>
      </footer>
    </article>
  );
}

export function ProofSummary({ version }: { version: any }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs">
      <Hash value={version.sha256} label="SHA-256" />
      <StatusBadge status={version.blockchain?.status} />
    </div>
  );
}
