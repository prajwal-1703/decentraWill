import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Upload } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label, remaining } from '../../lib/format';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Field, Input, KeyValue, Loaded, Notice, PageHeader, Select, Stat, StatusBadge, Textarea, Timeline } from '../../ui';

const OPEN = (c: any) => !['REJECTED', 'CLOSED'].includes(c.status);

export function ExecutorDashboard() {
  const { estate } = useAuth();
  const id = estate!.id;
  const overview = useAsync(() => api.get(`/estates/${id}`), [id]);
  const cases = useAsync(() => api.get(`/estates/${id}/activation-cases`), [id]);
  const tasks = useAsync(() => api.get('/tasks', { estateId: id }), [id]);
  const transfers = useAsync(() => api.get(`/estates/${id}/transfer-cases`, { limit: 100 }), [id]);
  const open = (cases.data ?? []).find(OPEN);
  const t = transfers.data?.items ?? [];
  return (
    <>
      <PageHeader title="Executor dashboard" subtitle={estate!.name} actions={<Link to="/executor/activation" className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-500">Activation workspace</Link>} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Will" value={overview.data?.will ? <StatusBadge status={overview.data.will.status} /> : '—'} />
        <Stat label="Activation case" value={open ? <StatusBadge status={open.status} /> : 'None open'} hint={open?.status === 'GRACE' ? remaining(open.gracePeriodEndsAt) : undefined} />
        <Stat label="Open tasks" value={tasks.data?.items.length ?? '—'} />
        <Stat label="Transfers done" value={`${t.filter((x: any) => x.status === 'COMPLETED').length} / ${t.length}`} />
      </div>
      <Notice tone="info">Activation requires evidence, verification by an advocate, a grace period during which the testator can stop it, and governance approval. Inactivity alone never activates an estate.</Notice>
    </>
  );
}

export function ActivationWorkspace() {
  const { estate } = useAuth();
  const id = estate!.id;
  const cases = useAsync(() => api.get(`/estates/${id}/activation-cases`), [id]);
  const open = (cases.data ?? []).find(OPEN) ?? (cases.data ?? []).find((c: any) => c.status === 'CLOSED');
  const [reason, setReason] = useState('');
  const submit = useAction();

  return (
    <>
      <PageHeader title="Activation" subtitle="Verification required — activation evidence must be submitted, verified and left unchallenged through the grace period before anything is released." />
      <Loaded state={cases}>
        {() =>
          open ? (
            <CaseWorkspace id={open.id} onChange={cases.reload} />
          ) : (
            <Card title="Request activation">
              <p className="mb-3 text-sm text-zinc-400">Submit only when you hold official evidence (for example a certificate issued by the competent authority). The testator is notified immediately and can stop the request.</p>
              <Field label="Reason and evidence summary" required>{(fid) => <Textarea id={fid} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
              <ErrorNotice error={submit.error} />
              <div className="mt-3">
                <ConfirmButton disabled={!reason.trim()} title="Submit activation request" message="This opens an activation case. You will then upload the evidence." onConfirm={async () => { await api.post('/activation-cases', { estateId: id, reason }, { idempotent: true }); setReason(''); cases.reload(); }}>
                  Submit request
                </ConfirmButton>
              </div>
            </Card>
          )
        }
      </Loaded>
    </>
  );
}

const STAGES = ['EVIDENCE_PENDING', 'VERIFICATION', 'GRACE', 'APPROVAL_PENDING', 'APPROVED', 'RELEASED', 'CLOSED'];
const STAGE_TITLES: Record<string, string> = { EVIDENCE_PENDING: 'Activation requested — evidence pending', VERIFICATION: 'Evidence submitted — advocate verification', GRACE: 'Grace period & challenge window', APPROVAL_PENDING: 'Governance approval', APPROVED: 'Approved', RELEASED: 'Controlled release & execution', CLOSED: 'Closed' };

function CaseWorkspace({ id, onChange }: { id: string; onChange: () => void }) {
  const { estate } = useAuth();
  const c = useAsync(() => api.get(`/activation-cases/${id}`), [id]);
  const upload = useAction();
  const act = useAction();
  const file = useRef<HTMLInputElement>(null);
  const reload = () => (c.reload(), onChange());

  return (
    <Loaded state={c}>
      {(k: any) => {
        const stageIndex = STAGES.indexOf(k.status === 'CHALLENGED' ? 'GRACE' : k.status);
        const graceOver = k.gracePeriodEndsAt && new Date(k.gracePeriodEndsAt) <= new Date();
        return (
          <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
            <div className="space-y-4">
              <Card title="Case" actions={<StatusBadge status={k.status} />}>
                <KeyValue items={[['Estate', estate?.name], ['Requested by', k.requesterName], ['Reason', k.reason], ['Will', label(k.willStatus)], ['Submitted', dateTime(k.submittedAt)], ['Release grants active', k.activeGrants]]} />
              </Card>
              <Card title="Evidence" actions={k.status === 'EVIDENCE_PENDING' && <><input ref={file} type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.docx" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f && (await upload.run(() => api.upload(`/activation-cases/${id}/evidence`, f)))) c.reload(); }} /><Button size="sm" variant="secondary" loading={upload.pending} onClick={() => file.current?.click()}><Upload className="h-4 w-4" /> Upload evidence</Button></>}>
                {k.evidence.length === 0 ? <p className="text-sm text-zinc-500">No evidence uploaded.</p> : <ul className="space-y-1 text-sm">{k.evidence.map((d: any) => <li key={d.id} className="flex gap-2">{d.fileName} <StatusBadge status={d.status} /></li>)}</ul>}
                <ErrorNotice error={upload.error} />
                {k.status === 'EVIDENCE_PENDING' && <Button className="mt-3" loading={act.pending} disabled={k.evidence.length === 0} onClick={() => act.run(() => api.post(`/activation-cases/${id}/submit-evidence`)).then((r) => r && reload())}>Submit evidence for verification</Button>}
              </Card>
              {k.status === 'GRACE' && (
                <Card title="Grace / challenge window">
                  <p className="text-sm text-zinc-300">Ends {dateTime(k.gracePeriodEndsAt)} · <strong>{remaining(k.gracePeriodEndsAt)}</strong></p>
                  <p className="mt-1 text-xs text-zinc-500">The governance vote opens automatically when it ends.</p>
                  {graceOver && <Button className="mt-3" loading={act.pending} onClick={() => act.run(() => api.post(`/activation-cases/${id}/open-approval`)).then((r) => r && reload())}>Open approval vote</Button>}
                </Card>
              )}
              {k.status === 'CHALLENGED' && <Notice tone="warning">Challenged: “{k.challengeReason}”. An advocate must resolve the challenge.</Notice>}
              {k.proposal && (
                <Card title="Governance" actions={<StatusBadge status={k.proposal.status} />}>
                  <p className="text-sm">{k.proposal.votesFor} for · {k.proposal.votesAgainst} against · quorum {k.proposal.quorum}, threshold {k.proposal.threshold} · deadline {dateTime(k.proposal.expiresAt)}</p>
                  <Link to="/governance" className="mt-2 inline-block text-sm text-emerald-400">Open governance</Link>
                </Card>
              )}
              {k.status === 'APPROVED' && (
                <Card title="Controlled release">
                  <p className="mb-3 text-sm text-zinc-300">Releases to each beneficiary, for a limited time, only the assets, evidence documents and will version the will allocates to them.</p>
                  <ConfirmButton title="Start controlled release" message="You will be asked to re-verify. Prerequisites are re-checked by the server." confirmLabel="Re-verify and release" onConfirm={() => api.post(`/activation-cases/${id}/release`, {}, { stepUp: 'Start controlled release' }).then(reload)}>Release resources</ConfirmButton>
                </Card>
              )}
              {k.status === 'RELEASED' && (
                <Card title="Execution">
                  {k.willStatus === 'CONTROLLED_RELEASE' ? (
                    <Button loading={act.pending} onClick={() => act.run(() => api.post(`/activation-cases/${id}/start-execution`)).then((r) => r && reload())}>Start execution (open transfer cases)</Button>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-sm text-zinc-300">Coordinate each transfer on the <Link to="/executor/transfers" className="text-emerald-400">Transfers</Link> page and finish your <Link to="/tasks" className="text-emerald-400">tasks</Link>. Then close the case.</p>
                      <ConfirmButton title="Close execution case" message="All transfer cases must be completed and all tasks decided." onConfirm={() => api.post(`/activation-cases/${id}/close`).then(reload)}>Close execution case</ConfirmButton>
                    </div>
                  )}
                </Card>
              )}
              {k.status === 'CLOSED' && k.willStatus === 'CLOSED' && (
                <Card title="Archive">
                  <ConfirmButton variant="secondary" title="Archive estate" message="Archiving ends all remaining access grants." requireText="ARCHIVE" onConfirm={() => api.post(`/estates/${k.estateId}/archive`).then(reload)}>Archive estate</ConfirmButton>
                </Card>
              )}
              <ErrorNotice error={act.error} />
              {['EVIDENCE_PENDING', 'VERIFICATION', 'GRACE', 'CHALLENGED'].includes(k.status) && (
                <ConfirmButton variant="ghost" size="sm" title="Withdraw request" message="Withdraw this activation request? The will returns to Active." confirmLabel="Withdraw" onConfirm={() => api.post(`/activation-cases/${id}/withdraw`, { reason: 'Withdrawn by requester' }).then(reload)}>Withdraw request</ConfirmButton>
              )}
            </div>
            <Card title="Timeline">
              <Timeline items={STAGES.map((s, i) => ({ title: STAGE_TITLES[s], state: k.status === 'REJECTED' ? (i === 0 ? 'failed' : 'todo') : i < stageIndex ? 'done' : i === stageIndex ? (s === 'CLOSED' ? 'done' : 'current') : 'todo' }))} />
              {k.status === 'REJECTED' && <p className="mt-3 text-xs text-red-400">Rejected: {k.rejectionReason}</p>}
            </Card>
          </div>
        );
      }}
    </Loaded>
  );
}

export function Transfers() {
  const { estate } = useAuth();
  const id = estate!.id;
  const transfers = useAsync(() => api.get(`/estates/${id}/transfer-cases`, { limit: 100 }), [id]);
  const docs = useAsync(() => api.get(`/estates/${id}/documents`, { category: 'TRANSFER_EVIDENCE', limit: 100 }), [id]);
  return (
    <>
      <PageHeader title="Transfers" subtitle="Physical and regulated assets: transfer coordination through the legal process, completed with evidence. Blockchain-native assets: controlled digital transfer after authorisation and step-up." actions={<Link to="/executor/documents" className="rounded-lg border border-zinc-700 px-3 py-2 text-sm">Upload transfer evidence</Link>} />
      <Loaded state={transfers}>
        {(page: any) => page.items.length === 0 ? <EmptyState title="No transfer cases" message="Transfer cases are opened when execution starts after controlled release." /> : (
          <div className="space-y-3">{page.items.map((t: any) => <TransferCard key={t.id} t={t} evidence={(docs.data?.items ?? []).filter((d: any) => d.status === 'AVAILABLE')} onChange={transfers.reload} />)}</div>
        )}
      </Loaded>
    </>
  );
}

function TransferCard({ t, evidence, onChange }: { t: any; evidence: any[]; onChange: () => void }) {
  const [wallet, setWallet] = useState(t.recipientWallet ?? '');
  const [amount, setAmount] = useState(t.amount ?? '');
  const [doc, setDoc] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const act = useAction();
  const digital = t.type === 'BLOCKCHAIN_NATIVE';
  const run = (fn: () => Promise<unknown>) => act.run(fn).then((r) => r !== undefined && onChange());
  return (
    <Card title={`${t.asset.label} → ${t.beneficiaryName ?? 'beneficiary'}`} actions={<><StatusBadge status={t.status} />{digital && t.chainStatus !== 'NOT_REQUESTED' && <StatusBadge status={t.chainMode === 'simulated' && t.chainStatus === 'CONFIRMED' ? 'SIMULATED' : t.chainStatus} text={`Chain: ${label(t.chainStatus)}${t.chainMode === 'simulated' ? ' (simulated)' : ''}`} />}</>}>
      <p className="text-xs text-zinc-400">{digital ? 'Controlled digital transfer' : 'Transfer coordination (external legal process — no blockchain transfer)'} · required evidence: {(t.requiredEvidence ?? []).join(', ')}</p>
      {t.acknowledgedAt && <p className="mt-1 text-xs text-emerald-400">Receipt acknowledged {dateTime(t.acknowledgedAt)}</p>}
      {t.failureReason && <p className="mt-1 text-xs text-red-400">{t.failureReason}</p>}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        {t.status === 'DRAFT' && digital && (
          <>
            <Input aria-label="Recipient wallet" placeholder="Beneficiary's verified wallet 0x…" className="w-80" value={wallet} onChange={(e) => setWallet(e.target.value)} />
            <Input aria-label="Amount (base units)" placeholder="Amount in wei / base units" className="w-56" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Button size="sm" variant="secondary" onClick={() => run(() => api.patch(`/transfer-cases/${t.id}`, { recipientWallet: wallet, amount }))}>Save</Button>
          </>
        )}
        {t.status === 'DRAFT' && <Button size="sm" onClick={() => run(() => api.post(`/transfer-cases/${t.id}/submit`))}>Submit for authorisation</Button>}
        {t.status === 'AUTHORIZATION_PENDING' && <span className="text-xs text-amber-300">{t.proposalId ? <Link to="/governance">Awaiting governance vote</Link> : 'Awaiting advocate authorisation'}</span>}
        {t.status === 'READY' && !digital && <Button size="sm" onClick={() => run(() => api.post(`/transfer-cases/${t.id}/start`))}>Start legal transfer process</Button>}
        {t.status === 'READY' && digital && (
          <ConfirmButton size="sm" title="Execute digital transfer" message={`Send ${t.amount} base units to ${t.recipientWallet}? You will be asked to re-verify. Confirmation is asynchronous.`} confirmLabel="Re-verify and execute" onConfirm={() => api.post(`/transfer-cases/${t.id}/execute`, {}, { idempotent: true, stepUp: 'Execute a blockchain asset transfer' }).then(onChange)}>
            Execute transfer
          </ConfirmButton>
        )}
        {t.status === 'IN_PROGRESS' && !digital && (
          <>
            <Select aria-label="Transfer evidence" className="w-64" value={doc} onChange={(e) => setDoc(e.target.value)}>
              <option value="">Choose transfer evidence</option>
              {evidence.map((d) => <option key={d.id} value={d.id}>{d.fileName}</option>)}
            </Select>
            <Button size="sm" disabled={!doc} onClick={() => run(() => api.post(`/transfer-cases/${t.id}/complete`, { evidenceDocumentId: doc }))}>Record completion</Button>
          </>
        )}
        {t.status === 'IN_PROGRESS' && digital && <span className="text-xs text-sky-300">Transaction submitted — awaiting confirmation.</span>}
        {['DRAFT', 'AUTHORIZATION_PENDING', 'READY'].includes(t.status) && (
          <>
            <Input aria-label="Block reason" placeholder="Reason to block" className="w-48" value={blockReason} onChange={(e) => setBlockReason(e.target.value)} />
            <Button size="sm" variant="ghost" disabled={!blockReason.trim()} onClick={() => run(() => api.post(`/transfer-cases/${t.id}/block`, { reason: blockReason }))}>Block</Button>
          </>
        )}
        {t.status === 'BLOCKED' && <Button size="sm" variant="secondary" onClick={() => run(() => api.post(`/transfer-cases/${t.id}/reopen`))}>Reopen</Button>}
      </div>
      <div className="mt-2"><ErrorNotice error={act.error} /></div>
    </Card>
  );
}
