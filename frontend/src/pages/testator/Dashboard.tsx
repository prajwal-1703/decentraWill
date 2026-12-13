import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAsync } from '../../lib/hooks';
import { dateTime, label } from '../../lib/format';
import { Card, ConfirmButton, EmptyState, Hash, Loaded, PageHeader, Stat, StatusBadge, Textarea } from '../../ui';
import { useState } from 'react';

export default function TestatorDashboard() {
  const { estate } = useAuth();
  const id = estate!.id;
  const overview = useAsync(() => api.get(`/estates/${id}`), [id]);
  const will = useAsync(() => api.get(`/estates/${id}/will`), [id]);
  const cases = useAsync(() => api.get(`/estates/${id}/activation-cases`), [id]);
  const audit = useAsync(() => api.get(`/estates/${id}/audit`, { limit: 6 }), [id]);
  const alerts = useAsync(() => api.get('/notifications', { category: 'SECURITY', unread: true, limit: 3 }), []);
  const [reason, setReason] = useState('');
  const openCase = (cases.data ?? []).find((c: any) => !['REJECTED', 'CLOSED', 'RELEASED'].includes(c.status));
  const draft = will.data?.versions?.find((v: any) => !v.immutable);
  const active = will.data?.versions?.find((v: any) => v.status === 'ACTIVE');

  return (
    <>
      <PageHeader
        title={estate!.name}
        subtitle="Your estate at a glance: what is done, what is pending, and what to do next."
        actions={
          <>
            <Link to="/testator/will/builder" className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-500">
              Continue will
            </Link>
            <Link to="/testator/assets" className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-200 hover:bg-zinc-900">
              Manage assets
            </Link>
            <Link to="/verification" className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-200 hover:bg-zinc-900">
              View verification
            </Link>
          </>
        }
      />

      {openCase && (
        <div role="alert" className="mb-6 rounded-xl border border-red-900 bg-red-950/40 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" aria-hidden />
            <div className="flex-1">
              <p className="font-medium text-red-200">An activation request is open for your estate ({label(openCase.status)})</p>
              <p className="mt-1 text-sm text-red-300/90">Submitted {dateTime(openCase.submittedAt)}. Reason given: “{openCase.reason}”. If this is a mistake, challenge it now: a challenge by you closes the case immediately.</p>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <Textarea aria-label="Challenge reason" rows={1} className="max-w-md" placeholder="e.g. I am alive and well" value={reason} onChange={(e) => setReason(e.target.value)} />
                <ConfirmButton variant="danger" disabled={!reason.trim()} title="Challenge activation" message="Your challenge rejects the activation case and records that you are active." confirmLabel="Challenge and stop" onConfirm={() => api.post(`/activation-cases/${openCase.id}/challenge`, { reason }).then(() => (cases.reload(), will.reload(), overview.reload()))}>
                  Challenge
                </ConfirmButton>
              </div>
            </div>
          </div>
        </div>
      )}

      <Loaded state={overview}>
        {(o: any) => (
          <>
            <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Estate" value={<StatusBadge status={o.status} />} hint={`Created ${dateTime(o.createdAt)}`} />
              <Stat label="Will" value={o.will ? <StatusBadge status={o.will.status} /> : 'Not started'} hint={o.activeVersion ? `Active: v${o.activeVersion.versionNo}` : 'No active version'} />
              <Stat label="Assets / documents" value={`${o.counts.assets} / ${o.counts.documents}`} />
              <Stat label="Participants" value={o.counts.participants} hint={<Link to="/testator/participants" className="text-emerald-400">Manage</Link>} />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Current version">
                {!o.will ? (
                  <EmptyState title="No will yet" message="Start the structured will builder." action={<Link className="text-sm text-emerald-400" to="/testator/will/builder">Start your will</Link>} />
                ) : (
                  <div className="space-y-3 text-sm">
                    {active && (
                      <div className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3">
                        <p className="text-zinc-100">Version {active.versionNo} is the active will</p>
                        <p className="mt-1">
                          <Hash value={active.sha256} label="SHA-256" />
                        </p>
                        <p className="mt-1 text-xs text-zinc-400">
                          Blockchain proof: <StatusBadge status={active.blockchain.mode === 'simulated' && active.blockchain.status === 'CONFIRMED' ? 'SIMULATED' : active.blockchain.status} text={active.blockchain.mode === 'simulated' ? `${label(active.blockchain.status)} (simulated)` : undefined} />
                        </p>
                      </div>
                    )}
                    {draft ? (
                      <div className="rounded-lg border border-zinc-800 p-3">
                        <p className="text-zinc-100">
                          Draft version {draft.versionNo} <StatusBadge status={draft.status} />
                        </p>
                        <p className="mt-1 text-xs text-zinc-400">
                          Advocate attestations: {draft.attestations.advocate} · Witness attestations: {draft.attestations.witness}
                        </p>
                        <p className="mt-1 text-xs text-zinc-400">Next: {draft.status === 'DRAFT' ? 'complete the draft and submit it for verification' : draft.status === 'VERIFICATION_PENDING' ? 'collect the required attestations and documents' : 'review and finalize'}</p>
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-500">No draft in progress. Changes to the active will are made in a new version.</p>
                    )}
                  </div>
                )}
              </Card>
              <Card title="Proof of life" actions={o.proofOfLife && <StatusBadge status={o.proofOfLife.status} />}>
                {o.proofOfLife ? (
                  <div className="space-y-2 text-sm">
                    <p>Last confirmed: {dateTime(o.proofOfLife.lastConfirmedAt)}</p>
                    <p>Next check: {dateTime(o.proofOfLife.nextCheckAt)}</p>
                    <Link to="/testator/proof-of-life" className="text-emerald-400">
                      Open proof-of-life
                    </Link>
                  </div>
                ) : (
                  <p className="text-sm text-zinc-500">Not configured.</p>
                )}
              </Card>
              <Card title="Security alerts">
                <Loaded state={alerts}>{(a: any) => (a.items.length === 0 ? <p className="text-sm text-zinc-500">No unread security alerts.</p> : <ul className="space-y-2 text-sm">{a.items.map((n: any) => <li key={n.id}><p className="text-zinc-100">{n.subject}</p><p className="text-xs text-zinc-500">{dateTime(n.createdAt)}</p></li>)}</ul>)}</Loaded>
              </Card>
              <Card title="Recent activity" actions={<Link className="text-xs text-emerald-400" to="/testator/activity">All activity</Link>}>
                <Loaded state={audit}>
                  {(a: any) => a.items.length === 0 ? <p className="text-sm text-zinc-500">No activity recorded yet.</p> : (
                    <ul className="space-y-2 text-sm">
                      {a.items.map((e: any) => (
                        <li key={e.id} className="flex justify-between gap-2">
                          <span className="text-zinc-200">{label(e.eventType)}</span>
                          <span className="shrink-0 text-xs text-zinc-500">{dateTime(e.occurredAt)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Loaded>
              </Card>
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}
