import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label, remaining } from '../../lib/format';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Field, Loaded, Notice, PageHeader, Stat, StatusBadge, Table, Textarea } from '../../ui';
import { WillDocument } from '../testator/WillDocument';
import { AttestPanel } from '../shared/Attest';

export function AdvocateDashboard() {
  const { estate } = useAuth();
  const desk = useAsync(() => api.get('/attestations/mine'), []);
  const cases = useAsync(() => api.get(`/estates/${estate!.id}/activation-cases`), [estate?.id]);
  const transfers = useAsync(() => api.get(`/estates/${estate!.id}/transfer-cases`, { limit: 100 }), [estate?.id]);
  const pending = (desk.data?.pending ?? []).filter((p: any) => p.role === 'ADVOCATE');
  const needVerify = (cases.data ?? []).filter((c: any) => ['VERIFICATION', 'CHALLENGED'].includes(c.status));
  const needApproval = (transfers.data?.items ?? []).filter((t: any) => t.status === 'AUTHORIZATION_PENDING' && !t.proposalId);
  return (
    <>
      <PageHeader title="Advocate dashboard" subtitle={`Working on ${estate!.name}. Your access is limited to estates you were invited to.`} />
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Versions awaiting your review" value={pending.length} />
        <Stat label="Activation evidence to verify" value={needVerify.length} />
        <Stat label="Transfers awaiting authorisation" value={needApproval.length} />
      </div>
      <Card title="Review requests">
        <Loaded state={desk}>
          {() => pending.length === 0 ? <EmptyState title="Nothing to review" /> : (
            <Table head={['Estate', 'Will', 'Version', 'Status', '']} rows={pending.map((p: any) => [p.estateName, p.willTitle, `v${p.versionNo}`, <StatusBadge key="s" status={p.status} />, <Link key="l" to={`/advocate/review/${p.versionId}`} className="text-emerald-400">Review</Link>])} />
          )}
        </Loaded>
      </Card>
      {needVerify.length > 0 && <Notice tone="warning"><Link to="/advocate/verification">Activation evidence is waiting for your verification.</Link></Notice>}
    </>
  );
}

export function ReviewList() {
  const desk = useAsync(() => api.get('/attestations/mine'), []);
  return (
    <>
      <PageHeader title="Will review" />
      <Loaded state={desk}>
        {(d: any) => (
          <div className="space-y-4">
            <Card title="Awaiting your review">
              <Table head={['Estate', 'Will', 'Version', '']} empty={<EmptyState title="No versions awaiting review" />} rows={d.pending.filter((p: any) => p.role === 'ADVOCATE').map((p: any) => [p.estateName, p.willTitle, `v${p.versionNo}`, <Link key="l" to={`/advocate/review/${p.versionId}`} className="text-emerald-400">Open workspace</Link>])} />
            </Card>
            <Card title="Your acknowledgements">
              <Table head={['Estate', 'Version', 'Status', 'Date']} empty={<p className="text-sm text-zinc-500">None yet.</p>} rows={d.receipts.filter((r: any) => r.role === 'ADVOCATE').map((r: any) => [r.estateName, `v${r.versionNo}`, <StatusBadge key="s" status={r.status} />, dateTime(r.attestedAt)])} />
            </Card>
          </div>
        )}
      </Loaded>
    </>
  );
}

export function ReviewWorkspace() {
  const { versionId } = useParams();
  const { estate } = useAuth();
  const version = useAsync(() => api.get(`/versions/${versionId}`), [versionId]);
  const audit = useAsync(() => (estate ? api.get(`/estates/${estate.id}/audit`, { limit: 8 }) : Promise.resolve({ items: [] })), [estate?.id, version.data?.revision]);
  const [comment, setComment] = useState('');
  const changes = useAction();
  return (
    <Loaded state={version}>
      {(v: any) => (
        <>
          <PageHeader title={`Review · ${v.will.title}`} subtitle={<>Version {v.versionNo} <StatusBadge status={v.status} /></>} />
          <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
            <div className="space-y-4">
              <WillDocument version={v} />
              {v.documents.length > 0 && (
                <Card title="Attached documents">
                  <ul className="space-y-2 text-sm">
                    {v.documents.map((d: any) => (
                      <li key={d.id} className="flex items-center justify-between gap-2">
                        {d.originalName} <span className="flex items-center gap-2"><StatusBadge status={d.status} /><Button size="sm" variant="ghost" aria-label="Download" disabled={d.status !== 'AVAILABLE'} onClick={() => api.download(`/documents/${d.id}/download`)}><Download className="h-4 w-4" /></Button></span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
            <div className="space-y-4">
              <AttestPanel version={v} role="ADVOCATE" estateName={estate?.name} onDone={version.reload} />
              {['VERIFICATION_PENDING', 'READY_TO_FINALIZE'].includes(v.status) && (
                <Card title="Request changes">
                  <Field label="Comment for the testator" required>{(id) => <Textarea id={id} rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
                  <div className="mt-3">
                    <ConfirmButton variant="secondary" disabled={!comment.trim()} title="Request changes" message="The version returns to Draft and the testator is notified with your comment." confirmLabel="Send back" onConfirm={() => changes.run(() => api.post(`/versions/${v.id}/request-changes`, { comment })).then(version.reload)}>
                      Request changes
                    </ConfirmButton>
                  </div>
                  <ErrorNotice error={changes.error} />
                </Card>
              )}
              <Card title="Other attestations">
                <ul className="space-y-1 text-sm">{v.attestations.map((a: any) => <li key={a.id}>{a.user.fullName ?? 'Participant'} · {label(a.role)} <StatusBadge status={a.status} /></li>)}</ul>
              </Card>
              <Card title="Recent estate activity">
                <Loaded state={audit}>{(a: any) => <ul className="space-y-1 text-xs text-zinc-400">{a.items.map((e: any) => <li key={e.id}>{label(e.eventType)} · {dateTime(e.occurredAt)}</li>)}</ul>}</Loaded>
              </Card>
            </div>
          </div>
        </>
      )}
    </Loaded>
  );
}

export function ActivationVerification() {
  const { estate } = useAuth();
  const cases = useAsync(() => api.get(`/estates/${estate!.id}/activation-cases`), [estate?.id]);
  const open = (cases.data ?? []).filter((c: any) => !['REJECTED', 'CLOSED'].includes(c.status));
  return (
    <>
      <PageHeader title="Activation evidence" subtitle="Verify evidence submitted for an activation. Inactivity alone is never evidence. You cannot verify a case you requested yourself." />
      <Loaded state={cases}>
        {() => open.length === 0 ? <EmptyState title="No open activation cases" /> : <div className="space-y-4">{open.map((c: any) => <CaseReview key={c.id} id={c.id} onChange={cases.reload} />)}</div>}
      </Loaded>
    </>
  );
}

function CaseReview({ id, onChange }: { id: string; onChange: () => void }) {
  const c = useAsync(() => api.get(`/activation-cases/${id}`), [id]);
  const [notes, setNotes] = useState('');
  const reload = () => (c.reload(), onChange());
  return (
    <Loaded state={c}>
      {(k: any) => (
        <Card title={`Activation requested by ${k.requesterName ?? 'participant'}`} actions={<StatusBadge status={k.status} />}>
          <p className="text-sm text-zinc-300">“{k.reason}” · {dateTime(k.submittedAt)}</p>
          <h3 className="mt-4 text-sm font-semibold">Evidence</h3>
          {k.evidence.length === 0 ? <p className="text-sm text-zinc-500">None uploaded yet.</p> : (
            <ul className="mt-2 space-y-1 text-sm">{k.evidence.map((d: any) => <li key={d.id} className="flex items-center gap-2">{d.fileName} <StatusBadge status={d.status} /> <Button size="sm" variant="ghost" disabled={d.status !== 'AVAILABLE'} onClick={() => api.download(`/documents/${d.id}/download`)}>Download</Button></li>)}</ul>
          )}
          {k.status === 'GRACE' && <p className="mt-3 text-sm text-amber-300">Grace / challenge window: {remaining(k.gracePeriodEndsAt)}</p>}
          {(k.status === 'VERIFICATION' || k.status === 'CHALLENGED') && (
            <div className="mt-4 space-y-3">
              {k.status === 'CHALLENGED' && <Notice tone="warning">Challenged: “{k.challengeReason}”</Notice>}
              <Field label="Verification notes" required>{(fid) => <Textarea id={fid} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
              <div className="flex flex-wrap gap-2">
                {k.status === 'VERIFICATION' ? (
                  <>
                    <ConfirmButton disabled={!notes.trim()} title="Verify evidence" message="Verifying opens the grace / challenge window. It does not release anything." onConfirm={() => api.post(`/activation-cases/${id}/verify`, { approved: true, notes }).then(reload)}>Evidence verified</ConfirmButton>
                    <ConfirmButton variant="danger" disabled={!notes.trim()} title="Reject evidence" message="Rejecting closes the case and returns the will to Active." confirmLabel="Reject" onConfirm={() => api.post(`/activation-cases/${id}/verify`, { approved: false, notes }).then(reload)}>Reject</ConfirmButton>
                  </>
                ) : (
                  <>
                    <ConfirmButton variant="danger" disabled={!notes.trim()} title="Uphold challenge" message="The activation case will be rejected." confirmLabel="Uphold" onConfirm={() => api.post(`/activation-cases/${id}/resolve-challenge`, { upheld: true, notes }).then(reload)}>Uphold challenge</ConfirmButton>
                    <ConfirmButton disabled={!notes.trim()} title="Dismiss challenge" message="The full grace period restarts." confirmLabel="Dismiss" onConfirm={() => api.post(`/activation-cases/${id}/resolve-challenge`, { upheld: false, notes }).then(reload)}>Dismiss challenge</ConfirmButton>
                  </>
                )}
              </div>
            </div>
          )}
          {k.status === 'GRACE' && (
            <div className="mt-3"><ConfirmButton variant="secondary" size="sm" title="Raise a challenge" message="Pauses the case until another advocate resolves it." onConfirm={() => api.post(`/activation-cases/${id}/challenge`, { reason: notes || 'Raised by advocate for review' }).then(reload)}>Challenge</ConfirmButton></div>
          )}
        </Card>
      )}
    </Loaded>
  );
}

export function TransferApprovals() {
  const { estate } = useAuth();
  const transfers = useAsync(() => api.get(`/estates/${estate!.id}/transfer-cases`, { limit: 100 }), [estate?.id]);
  return (
    <>
      <PageHeader title="Transfer approvals" subtitle="Authorise transfer cases opened by the executor. Digital transfers governed by policy are authorised by a vote instead." />
      <Loaded state={transfers}>
        {(page: any) => (
          <Card>
            <Table
              head={['Asset', 'Type', 'Beneficiary', 'Status', '']}
              empty={<EmptyState title="No transfer cases" />}
              rows={page.items.map((t: any) => [
                t.asset.label,
                t.type === 'PHYSICAL_LEGAL' ? 'Legal transfer coordination' : 'Controlled digital transfer',
                t.beneficiaryName ?? '—',
                <StatusBadge key="s" status={t.status} />,
                t.status === 'AUTHORIZATION_PENDING' && !t.proposalId ? (
                  <ConfirmButton key="a" size="sm" title="Authorise transfer case" message={`Authorise the transfer of ${t.asset.label} to ${t.beneficiaryName}? You will be asked to re-verify.`} confirmLabel="Re-verify and authorise" onConfirm={() => api.post(`/transfer-cases/${t.id}/approve`, {}, { stepUp: 'Authorise an asset transfer' }).then(transfers.reload)}>Authorise</ConfirmButton>
                ) : t.proposalId && t.status === 'AUTHORIZATION_PENDING' ? <Link key="g" to="/governance" className="text-xs text-emerald-400">Vote</Link> : null,
              ])}
            />
          </Card>
        )}
      </Loaded>
    </>
  );
}
