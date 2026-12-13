import { useState } from 'react';
import { api } from '../../lib/api';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label } from '../../lib/format';
import { Button, Card, ConfirmButton, Dialog, EmptyState, ErrorNotice, Field, Hash, Input, Loaded, Notice, PageHeader, Select, Stat, StatusBadge, Table, Textarea } from '../../ui';

export function AdminDashboard() {
  const overview = useAsync(() => api.get('/admin/overview'), []);
  return (
    <>
      <PageHeader title="Platform operations" subtitle="Operational health and metadata. Administrators have no routine access to private will content." actions={<Button variant="secondary" onClick={overview.reload}>Refresh</Button>} />
      <Loaded state={overview}>
        {(o: any) => (
          <>
            <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="System" value={<StatusBadge status={o.health.status === 'OK' ? 'ACTIVE' : o.health.status === 'DEGRADED' ? 'PENDING' : 'FAILED'} text={o.health.status} />} />
              <Stat label="Users / estates" value={`${o.users} / ${o.estates}`} />
              <Stat label="Open activations" value={o.openActivations} />
              <Stat label="Blockchain" value={label(o.blockchain.mode)} hint={o.blockchain.name} />
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Components">
                <ul className="space-y-2 text-sm">{Object.entries(o.health.services).map(([k, v]) => <li key={k} className="flex justify-between"><span>{label(k)}</span><StatusBadge status={v === 'UP' ? 'ACTIVE' : v === 'SIMULATED' ? 'SIMULATED' : 'FAILED'} text={String(v)} /></li>)}</ul>
              </Card>
              <Card title="Security events (24h)">
                {Object.keys(o.securityEvents24h).length === 0 ? <p className="text-sm text-zinc-500">None.</p> : <ul className="space-y-2 text-sm">{Object.entries(o.securityEvents24h).map(([k, v]) => <li key={k} className="flex justify-between"><StatusBadge status={k} /><span>{String(v)}</span></li>)}</ul>}
              </Card>
              <Card title="Backlogs">
                <ul className="space-y-2 text-sm">
                  <li className="flex justify-between"><span>Pending chain transactions</span><span>{o.blockchain.pendingTx}</span></li>
                  <li className="flex justify-between"><span>Anchors needing reconciliation</span><span>{o.blockchain.reconciliation}</span></li>
                  {Object.entries(o.outbox).map(([k, v]) => <li key={k} className="flex justify-between"><span>Outbox {label(k)}</span><span>{String(v)}</span></li>)}
                </ul>
              </Card>
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}

export function AdminSecurity() {
  const [severity, setSeverity] = useState('');
  const events = useAsync(() => api.get('/admin/security-events', { severity: severity || undefined, limit: 100 }), [severity]);
  return (
    <>
      <PageHeader title="Security events" />
      <Select aria-label="Severity" className="mb-4 w-48" value={severity} onChange={(e) => setSeverity(e.target.value)}>
        <option value="">All severities</option>
        {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => <option key={s}>{s}</option>)}
      </Select>
      <Loaded state={events}>
        {(page: any) => <Card><Table head={['When', 'Severity', 'Event', 'Description', 'User']} empty={<EmptyState title="No security events" />} rows={page.items.map((e: any) => [dateTime(e.createdAt), <StatusBadge key="s" status={e.severity} />, label(e.eventType), <span key="d" className="text-xs">{e.description}</span>, <span key="u" className="font-mono text-[11px]">{e.userId?.slice(0, 8) ?? '—'}</span>])} /></Card>}
      </Loaded>
    </>
  );
}

export function AdminJobs() {
  const queues = useAsync(() => api.get('/admin/queues'), []);
  const [selected, setSelected] = useState<string | null>(null);
  const failed = useAsync(() => (selected ? api.get(`/admin/queues/${selected}/failed`) : Promise.resolve([])), [selected]);
  const notifications = useAsync(() => api.get('/admin/notifications/failed'), []);
  const kyc = useAsync(() => api.get('/admin/kyc/callbacks'), []);
  const replay = useAction();
  const [since, setSince] = useState('');
  const [result, setResult] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Jobs & queues" />
      <Loaded state={queues}>
        {(q: any) => (
          <Card title="Queues" actions={<Button size="sm" variant="secondary" onClick={queues.reload}>Refresh</Button>}>
            <Table head={['Queue', 'Waiting', 'Active', 'Delayed', 'Failed (dead letter)', '']} rows={Object.entries(q.queues).map(([name, c]: any) => [name, c.waiting, c.active, c.delayed, c.failed, c.failed > 0 ? <Button key="v" size="sm" variant="ghost" onClick={() => setSelected(name)}>Inspect</Button> : null])} />
          </Card>
        )}
      </Loaded>
      {selected && (
        <Card title={`Failed jobs: ${selected}`} className="mt-4">
          <Loaded state={failed}>{(rows: any[]) => <Table head={['Job', 'Attempts', 'Reason', 'Reference', '']} rows={rows.map((j) => [j.name, j.attemptsMade, <span key="r" className="text-xs">{j.failedReason}</span>, <span key="b" className="text-[11px]">{j.meta?.businessRef}</span>, <Button key="x" size="sm" onClick={() => api.post(`/admin/queues/${selected}/jobs/${j.id}/retry`).then(failed.reload)}>Retry</Button>])} />}</Loaded>
        </Card>
      )}
      <Card title="Outbox replay" className="mt-4">
        <p className="mb-3 text-sm text-zinc-400">Re-queue FAILED outbox events, or every event since a timestamp after a database restore. Consumers are idempotent: replays never duplicate anchors, transfers or notifications.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Since (optional)">{(id) => <Input id={id} type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)} />}</Field>
          <ConfirmButton title="Replay outbox" message={since ? `Re-queue every outbox event since ${since}?` : 'Re-queue all FAILED outbox events?'} onConfirm={async () => { const r = await api.post('/admin/outbox/replay', since ? { since: new Date(since).toISOString() } : {}); setResult(`${r.requeued} event(s) re-queued.`); queues.reload(); }}>Replay</ConfirmButton>
        </div>
        {result && <div className="mt-3"><Notice tone="success">{result}</Notice></div>}
        <ErrorNotice error={replay.error} />
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Failed notifications"><Loaded state={notifications}>{(rows: any[]) => <Table head={['Type', 'Channel', 'Attempts', 'Error']} empty={<p className="text-sm text-zinc-500">None.</p>} rows={rows.map((n) => [label(n.type), n.channel, n.attempts, <span key="e" className="text-xs">{n.lastError}</span>])} />}</Loaded></Card>
        <Card title="KYC callbacks"><Loaded state={kyc}>{(rows: any[]) => <Table head={['Provider', 'Event', 'Type', 'Received']} empty={<p className="text-sm text-zinc-500">None.</p>} rows={rows.map((e) => [e.provider, <span key="i" className="font-mono text-[11px]">{e.providerEventId.slice(0, 18)}</span>, label(e.eventType), dateTime(e.processedAt)])} />}</Loaded></Card>
      </div>
    </>
  );
}

export function AdminReconciliation() {
  const [status, setStatus] = useState('');
  const anchors = useAsync(() => api.get('/admin/blockchain/anchors', { status: status || undefined }), [status]);
  const txs = useAsync(() => api.get('/admin/blockchain/transactions', { status: status || undefined }), [status]);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Blockchain reconciliation" subtitle="A transaction is shown as confirmed only after the node reports a successful receipt and, for anchors, the on-chain hash matches." actions={<><ConfirmButton variant="secondary" title="Reconcile now" message="Poll the chain for every pending transaction?" onConfirm={async () => { const r = await api.post('/admin/blockchain/reconcile'); setMsg(`Confirmed ${r.confirmed}, failed ${r.failed}, needs reconciliation ${r.reconciliationRequired}, recovered ${r.recovered}.`); anchors.reload(); txs.reload(); }}>Reconcile now</ConfirmButton><ConfirmButton variant="secondary" title="Anchor audit checkpoint" message="Verify the audit chain and anchor its head hash on-chain?" onConfirm={async () => { const r = await api.post('/admin/audit/checkpoint'); setMsg(`Audit head ${r.headHash.slice(0, 12)}… submitted (${r.mode}).`); txs.reload(); }}>Audit checkpoint</ConfirmButton></>} />
      {msg && <div className="mb-4"><Notice tone="info">{msg}</Notice></div>}
      <Select aria-label="Status" className="mb-4 w-64" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All statuses</option>
        {['PENDING', 'CONFIRMED', 'FAILED', 'RECONCILIATION_REQUIRED'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
      </Select>
      <Card title="Version anchors">
        <Loaded state={anchors}>{(rows: any[]) => <Table head={['Version', 'Status', 'Mode', 'Transaction', 'Attempts', 'Error', '']} empty={<EmptyState title="No anchors" />} rows={rows.map((a) => [a.versionRef, <StatusBadge key="s" status={a.status} />, a.mode ?? '—', <Hash key="t" value={a.txHash} />, a.attempts, <span key="e" className="text-xs text-red-300">{a.lastError}</span>, ['FAILED', 'RECONCILIATION_REQUIRED'].includes(a.status) ? <ConfirmButton key="r" size="sm" title="Retry anchor" message="Re-checks the chain first, so an existing registration is never duplicated." onConfirm={() => api.post(`/admin/blockchain/anchors/${a.id}/retry`).then(anchors.reload)}>Retry</ConfirmButton> : null])} />}</Loaded>
      </Card>
      <Card title="Chain transactions" className="mt-4">
        <Loaded state={txs}>{(rows: any[]) => <Table head={['Operation', 'Status', 'Mode', 'Transaction', 'Block', 'Created']} empty={<EmptyState title="No transactions" />} rows={rows.map((t) => [label(t.operationType), <StatusBadge key="s" status={t.status} />, t.mode, <Hash key="h" value={t.txHash} />, t.blockNumber ?? '—', dateTime(t.createdAt)])} />}</Loaded>
      </Card>
    </>
  );
}

function ReasonAction({ children, title, message, confirmLabel, variant = 'secondary', defaultReason, onConfirm }: { children: string; title: string; message: string; confirmLabel: string; variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; defaultReason: string; onConfirm: (reason: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(defaultReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  return (
    <>
      <Button size="sm" variant={variant} onClick={() => (setText(defaultReason), setError(undefined), setOpen(true))}>
        {children}
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={title}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button
              variant={variant}
              loading={busy}
              disabled={!text.trim()}
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  await onConfirm(text.trim());
                  setOpen(false);
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <p className="text-zinc-300">{message}</p>
        <Field label="Reason (audited)" required>
          {(id) => <Input id={id} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Identity verified" />}
        </Field>
        <ErrorNotice error={error} />
      </Dialog>
    </>
  );
}

export function AdminUsers() {
  const [q, setQ] = useState('');
  const users = useAsync(() => api.get('/admin/users', { q: q || undefined, limit: 100 }), [q]);
  const [reason, setReason] = useState('');
  return (
    <>
      <PageHeader title="Users" subtitle="Support view: account state only. Actions require re-verification and an audited reason." />
      <div className="mb-4 flex flex-wrap gap-2">
        <Input aria-label="Search email" placeholder="Search email" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
        <Input aria-label="Default reason for actions" placeholder="Default reason (optional — or enter in dialog)" className="max-w-sm" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <Loaded state={users}>
        {(page: any) => (
          <Card>
            <Table
              head={['User', 'Status', 'Identity', 'Failed logins', 'Estates', '']}
              rows={page.items.map((u: any) => [
                <span key="u">{u.fullName ?? '—'}<span className="block text-xs text-zinc-500">{u.email}</span></span>,
                <span key="s"><StatusBadge status={u.status} />{u.lockedUntil && new Date(u.lockedUntil) > new Date() && <span className="block text-[11px] text-amber-400">Locked</span>}</span>,
                <StatusBadge key="k" status={u.kycStatus} />,
                u.failedLogins,
                u.memberships,
                <span key="a" className="flex flex-wrap gap-1">
                  {(['SUSPEND', 'REINSTATE', 'UNLOCK'] as const).map((action) => (
                    <ReasonAction key={action} variant={action === 'SUSPEND' ? 'danger' : 'ghost'} defaultReason={reason} title={`${label(action)} account`} message={`${label(action)} ${u.email}?`} confirmLabel={label(action)} onConfirm={(r) => api.post(`/admin/users/${u.id}/status`, { action, reason: r }, { stepUp: 'Change an account state' }).then(users.reload)}>
                      {label(action)}
                    </ReasonAction>
                  ))}
                  {u.twoStepEnabled && <ReasonAction variant="ghost" defaultReason={reason} title="Reset two-step sign-in" message={`Turn off ${u.email}'s authenticator app and recovery codes and sign out all their sessions? Only do this after confirming their identity out of band.`} confirmLabel="Reset" onConfirm={(r) => api.post(`/admin/users/${u.id}/status`, { action: 'RESET_MFA', reason: r }, { stepUp: 'Reset two-step sign-in' }).then(users.reload)}>Reset 2-step</ReasonAction>}
                  {u.kycStatus === 'PENDING' && (
                    <>
                      <ReasonAction variant="secondary" defaultReason={reason} title="Approve identity verification" message={`Approve ${u.email}'s pending KYC?`} confirmLabel="Approve KYC" onConfirm={(r) => api.post(`/admin/users/${u.id}/kyc/review`, { status: 'VERIFIED', reason: r }, { stepUp: 'Approve identity verification' }).then(users.reload)}>Approve KYC</ReasonAction>
                      <ReasonAction variant="danger" defaultReason={reason} title="Reject identity verification" message={`Reject ${u.email}'s pending KYC?`} confirmLabel="Reject KYC" onConfirm={(r) => api.post(`/admin/users/${u.id}/kyc/review`, { status: 'REJECTED', reason: r }, { stepUp: 'Reject identity verification' }).then(users.reload)}>Reject KYC</ReasonAction>
                    </>
                  )}
                  {u.kycStatus === 'VERIFIED' && <ReasonAction variant="ghost" defaultReason={reason} title="Revoke identity verification" message={`Revoke ${u.email}'s identity verification?`} confirmLabel="Revoke" onConfirm={(r) => api.post(`/admin/users/${u.id}/kyc/revoke`, { reason: r }, { stepUp: 'Revoke identity verification' }).then(users.reload)}>Revoke KYC</ReasonAction>}
                </span>,
              ])}
            />
          </Card>
        )}
      </Loaded>
    </>
  );
}

export function AdminEstates() {
  const estates = useAsync(() => api.get('/admin/estates', { limit: 100 }), []);
  return (
    <>
      <PageHeader title="Estates" subtitle="Operational metadata only — no names, content, documents or assets." />
      <Loaded state={estates}>{(page: any) => <Card><Table head={['Estate', 'Status', 'Will', 'Participants', 'Documents', 'Assets', 'Created']} rows={page.items.map((e: any) => [<span key="i" className="font-mono text-[11px]">{e.id.slice(0, 8)}</span>, <StatusBadge key="s" status={e.status} />, <StatusBadge key="w" status={e.willStatus} />, e.participants, e.documents, e.assets, date(e.createdAt)])} /></Card>}</Loaded>
    </>
  );
}
const date = (v: string) => new Date(v).toLocaleDateString();

export function AdminAudit() {
  const verify = useAction();
  const [chain, setChain] = useState<any>(null);
  const [filters, setFilters] = useState({ eventType: '', estateId: '' });
  const events = useAsync(() => api.get('/admin/audit', { limit: 50, eventType: filters.eventType || undefined, estateId: filters.estateId || undefined }), [filters.eventType, filters.estateId]);
  return (
    <>
      <PageHeader title="Audit" actions={<Button loading={verify.pending} onClick={() => verify.run(() => api.get('/admin/audit/verify').then(setChain))}>Verify entire audit chain</Button>} />
      {chain && <div className="mb-4"><Notice tone={chain.valid ? 'success' : 'warning'}>{chain.valid ? `Chain intact: ${chain.verifiedCount} events verified. Head ${chain.headHash.slice(0, 16)}…` : `Chain broken at event ${chain.brokenEventId} (${label(chain.reason)}) after ${chain.verifiedCount} verified events.`}</Notice></div>}
      <ErrorNotice error={verify.error} />
      <div className="mb-4 flex flex-wrap gap-2">
        <Input aria-label="Event type" placeholder="Event type, e.g. ADMIN_ACCESS" className="max-w-xs" value={filters.eventType} onChange={(e) => setFilters({ ...filters, eventType: e.target.value.toUpperCase().trim() })} />
        <Input aria-label="Estate id" placeholder="Estate id" className="max-w-xs" value={filters.estateId} onChange={(e) => setFilters({ ...filters, estateId: e.target.value.trim() })} />
      </div>
      <Loaded state={events}>{(page: any) => <Card><Table head={['#', 'When', 'Event', 'Resource', 'Actor', 'Hash']} rows={page.items.map((e: any) => [e.seq, dateTime(e.occurredAt), label(e.eventType), label(e.resourceType), e.actor?.email ?? 'System', <Hash key="h" value={e.currentHash} />])} /></Card>}</Loaded>
    </>
  );
}

export function AdminSupport() {
  const [documentId, setDocumentId] = useState('');
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Exceptional access" subtitle="For authorised investigations only. Every use requires a written reason and re-verification, is permanently recorded in the audit trail as ADMIN_ACCESS, raises a security event, and notifies the estate owner." />
      <Card>
        <div className="max-w-xl space-y-4">
          <Field label="Document id" required>{(id) => <Input id={id} value={documentId} onChange={(e) => setDocumentId(e.target.value.trim())} />}</Field>
          <Field label="Reason (case or ticket reference and justification)" required hint="At least 20 characters.">{(id) => <Textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          <ConfirmButton variant="danger" disabled={!documentId || reason.trim().length < 20} requireText="ACCESS" title="Exceptional document access" message="This access is audited and the estate owner will be notified." confirmLabel="Re-verify and access" onConfirm={async () => { const r = await api.download('/admin/exceptional-access', { method: 'POST', body: { documentId, reason }, stepUp: 'Exceptional administrative document access' }); setDone(`Downloaded ${r.name} (SHA-256 ${r.sha256?.slice(0, 12)}…). The access has been audited.`); }}>
            Access document
          </ConfirmButton>
          {done && <Notice tone="warning">{done}</Notice>}
        </div>
      </Card>
    </>
  );
}
