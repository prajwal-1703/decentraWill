import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Download, ShieldCheck, Upload } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { bytes, date, dateTime, label, money } from '../../lib/format';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Field, Hash, Input, KeyValue, Loaded, Notice, PageHeader, RoleBadge, Select, StatusBadge, Table, Timeline } from '../../ui';
import { WillDocument } from './WillDocument';

const useEstateId = () => useAuth().estate!.id;

// ───────────────────────── Versions ─────────────────────────

export function Versions() {
  const estateId = useEstateId();
  const will = useAsync(() => api.get(`/estates/${estateId}/will`), [estateId]);
  return (
    <>
      <PageHeader title="Version history" subtitle="Every finalized version is immutable and keeps its own hash and proofs. Changes always create a new version." />
      <Loaded state={will}>
        {(w: any) =>
          !w.will ? (
            <EmptyState title="No will yet" action={<Link to="/testator/will/builder" className="text-sm text-emerald-400">Start your will</Link>} />
          ) : (
            <Card>
              <Timeline
                items={w.versions.map((v: any) => ({
                  title: `Version ${v.versionNo} · ${label(v.status)}${v.status === 'ACTIVE' ? ' (current)' : ''}`,
                  state: v.status === 'ACTIVE' ? 'done' : v.immutable ? 'done' : 'current',
                  at: `Created ${dateTime(v.createdAt)} by ${v.createdBy.fullName ?? 'participant'}${v.finalizedAt ? ` · finalized ${dateTime(v.finalizedAt)}` : ''}`,
                  detail: (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {v.sha256 ? <Hash value={v.sha256} label="SHA-256" /> : <span>Draft · {v.changeSummary ?? 'no summary'}</span>}
                      <span>Attestations: {v.attestations.advocate} advocate, {v.attestations.witness} witness</span>
                      {v.immutable && <StatusBadge status={v.blockchain.mode === 'simulated' && v.blockchain.status === 'CONFIRMED' ? 'SIMULATED' : v.blockchain.status} text={`Proof: ${label(v.blockchain.status)}${v.blockchain.mode === 'simulated' ? ' (simulated)' : ''}`} />}
                      <Link to={`/testator/will/versions/${v.id}`} className="text-emerald-400 hover:underline">
                        Open
                      </Link>
                    </div>
                  ),
                }))}
              />
            </Card>
          )
        }
      </Loaded>
    </>
  );
}

export function VersionDetail() {
  const { versionId } = useParams();
  const version = useAsync(() => api.get(`/versions/${versionId}`), [versionId]);
  const proof = useAsync(() => api.get(`/versions/${versionId}/blockchain-proof`).catch(() => null), [versionId]);
  const integrity = useAction();
  const onchain = useAction();
  const [check, setCheck] = useState<any>(null);
  const [chain, setChain] = useState<any>(null);
  return (
    <Loaded state={version}>
      {(v: any) => (
        <>
          <PageHeader title={`Version ${v.versionNo}`} subtitle={<StatusBadge status={v.status} />} />
          <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
            <WillDocument version={v} />
            <div className="space-y-4">
              <Card title="Integrity">
                {v.sha256 ? (
                  <>
                    <p className="break-all font-mono text-xs text-zinc-300">{v.sha256}</p>
                    <Button className="mt-3" size="sm" variant="secondary" loading={integrity.pending} onClick={() => integrity.run(() => api.post(`/versions/${v.id}/verify`).then(setCheck))}>
                      <ShieldCheck className="h-4 w-4" /> Recompute and verify
                    </Button>
                    {check && <div className="mt-3"><Notice tone={check.verified ? 'success' : 'warning'}>{check.verified ? 'Integrity verified: the stored version reproduces this hash.' : 'Mismatch: the recomputed hash differs from the recorded hash.'}</Notice></div>}
                    <ErrorNotice error={integrity.error} />
                  </>
                ) : (
                  <p className="text-sm text-zinc-500">Assigned at finalization.</p>
                )}
              </Card>
              <Card title="Blockchain proof">
                {proof.data ? (
                  <>
                    <KeyValue
                      items={[
                        ['Status', <StatusBadge key="s" status={proof.data.simulated && proof.data.status === 'CONFIRMED' ? 'SIMULATED' : proof.data.status} text={proof.data.simulated ? `${label(proof.data.status)} (simulated)` : undefined} />],
                        ['Network', proof.data.network],
                        ['Transaction', <Hash key="t" value={proof.data.txHash} />],
                        ['Block', proof.data.blockNumber ?? '—'],
                        ['Confirmed', dateTime(proof.data.confirmedAt)],
                      ]}
                    />
                    {proof.data.simulated && <p className="mt-3 text-xs text-gold-400">Simulated mode: no blockchain is connected to this deployment, so this record is not an on-chain proof.</p>}
                    {proof.data.lastError && <p className="mt-2 text-xs text-red-400">{proof.data.lastError}</p>}
                    {proof.data.explorerUrl && <a className="mt-2 block text-xs text-emerald-400" href={proof.data.explorerUrl} target="_blank" rel="noreferrer">View on block explorer</a>}
                    <Button className="mt-3" size="sm" variant="secondary" loading={onchain.pending} onClick={() => onchain.run(() => api.post(`/versions/${v.id}/blockchain-proof/verify`).then(setChain))}>
                      Verify on chain now
                    </Button>
                    {chain && <p className="mt-2 text-xs text-zinc-300">{chain.reason}</p>}
                    <ErrorNotice error={onchain.error} />
                  </>
                ) : (
                  <p className="text-sm text-zinc-500">Not requested (drafts are not anchored).</p>
                )}
              </Card>
              <Card title="Attestations">
                {v.attestations.length === 0 ? <p className="text-sm text-zinc-500">None.</p> : (
                  <ul className="space-y-3 text-sm">
                    {v.attestations.map((a: any) => (
                      <li key={a.id} className="space-y-1">
                        <div>
                          {a.user.fullName ?? 'Participant'} · {label(a.role)} <StatusBadge status={a.status} />
                          <p className="text-xs text-zinc-500">
                            {label(a.method)} · {dateTime(a.attestedAt)}
                            {a.fingerprint && <> · Key <Hash value={a.fingerprint} /></>}
                          </p>
                        </div>
                        {a.hasSignature && <VerifySigButton attestationId={a.id} />}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </Loaded>
  );
}

function VerifySigButton({ attestationId }: { attestationId: string }) {
  const [res, setRes] = useState<any>(null);
  const act = useAction();
  return (
    <div>
      <Button size="sm" variant="ghost" loading={act.pending} onClick={() => act.run(() => api.get(`/attestations/${attestationId}/verify-signature`).then(setRes))}>
        Verify signature
      </Button>
      {res && (
        <span className={`ml-2 text-xs ${res.verified ? 'text-emerald-400' : 'text-red-400'}`}>
          {res.verified ? 'Valid cryptographic signature' : 'Invalid signature'}
        </span>
      )}
      <ErrorNotice error={act.error} />
    </div>
  );
}

// ───────────────────────── Assets ─────────────────────────

const CATEGORIES = ['REAL_ESTATE', 'BANK_ACCOUNT', 'FINANCIAL_ACCOUNT', 'INVESTMENT', 'INSURANCE', 'VEHICLE', 'JEWELLERY', 'VALUABLES', 'BUSINESS', 'CRYPTOCURRENCY', 'BLOCKCHAIN_TOKEN', 'NFT', 'DOMAIN', 'DIGITAL_ACCOUNT', 'INTELLECTUAL_PROPERTY', 'DOCUMENT', 'CUSTOM'];

export function Assets() {
  const estateId = useEstateId();
  const assets = useAsync(() => api.get(`/estates/${estateId}/assets`, { limit: 100 }), [estateId]);
  const [form, setForm] = useState({ label: '', category: 'REAL_ESTATE', valuation: '', currency: 'USD', isDigital: false, tokenStandard: 'NATIVE_ETH', tokenAddress: '', tokenId: '', institution: '' });
  const create = useAction();
  const set = (k: keyof typeof form) => (e: any) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <>
      <PageHeader title="Assets" subtitle="Register what the will covers. Physical and regulated assets are transferred through the legal process; only blockchain-native assets can use the controlled digital transfer path." />
      <Loaded state={assets}>
        {(page: any) =>
          page.items.length === 0 ? (
            <EmptyState title="No assets yet" message="Add your first asset below." />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {page.items.map((a: any) => {
                const total = a.allocations.reduce((s: number, x: any) => s + (x.percentage ?? 0), 0);
                return (
                  <Link key={a.id} to={`/testator/assets/${a.id}`} className="block rounded-xl border border-[#232936] bg-[#15181F] p-4 hover:border-zinc-600">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-medium text-zinc-100">{a.label}</p>
                      <StatusBadge status={a.status === 'REGISTERED' ? 'ACTIVE' : a.status} text={label(a.status)} />
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      {label(a.category)} · {money(a.valuation, a.currency)} {a.isDigital && '· blockchain-native'}
                    </p>
                    <p className="mt-2 text-xs text-zinc-400">
                      {a.allocations.length} beneficiar{a.allocations.length === 1 ? 'y' : 'ies'} · <span className={total === 100 ? 'text-emerald-400' : 'text-amber-400'}>{total}% allocated</span> · {a.documentCount} document(s)
                    </p>
                  </Link>
                );
              })}
            </div>
          )
        }
      </Loaded>
      <Card title="Add an asset" className="mt-6">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const body: any = { label: form.label, category: form.category, currency: form.currency, isDigital: form.isDigital, details: form.institution ? { institution: form.institution } : undefined };
            if (form.valuation) body.valuation = Number(form.valuation);
            if (form.isDigital) Object.assign(body, { tokenStandard: form.tokenStandard, tokenAddress: form.tokenAddress || undefined, tokenId: form.tokenId || undefined });
            if (await create.run(() => api.post(`/estates/${estateId}/assets`, body))) {
              setForm({ ...form, label: '', valuation: '', tokenAddress: '', tokenId: '', institution: '' });
              assets.reload();
            }
          }}
        >
          <Field label="Name" required>{(id) => <Input id={id} value={form.label} onChange={set('label')} required />}</Field>
          <Field label="Type" required>
            {(id) => (
              <Select id={id} value={form.category} onChange={set('category')}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Estimated value">{(id) => <Input id={id} type="number" min="0" step="0.01" value={form.valuation} onChange={set('valuation')} />}</Field>
          <Field label="Currency">{(id) => <Input id={id} maxLength={3} value={form.currency} onChange={set('currency')} />}</Field>
          <Field label="Institution / ownership note">{(id) => <Input id={id} value={form.institution} onChange={set('institution')} />}</Field>
          <label className="flex items-center gap-2 self-end text-sm text-zinc-300">
            <input type="checkbox" checked={form.isDigital} onChange={set('isDigital')} /> Blockchain-native asset
          </label>
          {form.isDigital && (
            <>
              <Field label="Token standard">
                {(id) => (
                  <Select id={id} value={form.tokenStandard} onChange={set('tokenStandard')}>
                    {['NATIVE_ETH', 'ERC20', 'ERC721', 'ERC1155'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                  </Select>
                )}
              </Field>
              {form.tokenStandard !== 'NATIVE_ETH' && <Field label="Token contract" required>{(id) => <Input id={id} value={form.tokenAddress} onChange={set('tokenAddress')} placeholder="0x…" required />}</Field>}
              {['ERC721', 'ERC1155'].includes(form.tokenStandard) && <Field label="Token ID">{(id) => <Input id={id} value={form.tokenId} onChange={set('tokenId')} />}</Field>}
            </>
          )}
          <div className="sm:col-span-2">
            <ErrorNotice error={create.error} />
            <Button type="submit" loading={create.pending} className="mt-2">Add asset</Button>
          </div>
        </form>
      </Card>
    </>
  );
}

export function AssetDetail() {
  const { assetId } = useParams();
  const estateId = useEstateId();
  const asset = useAsync(() => api.get(`/assets/${assetId}`), [assetId]);
  const participants = useAsync(() => api.get(`/estates/${estateId}/participants`), [estateId]);
  const [rows, setRows] = useState<{ beneficiaryId: string; percentage: string; instructions: string }[]>([]);
  const save = useAction();
  const upload = useAction();
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (asset.data) setRows(asset.data.allocations.map((a: any) => ({ beneficiaryId: a.beneficiaryId, percentage: String(a.percentage ?? ''), instructions: a.instructions ?? '' })));
  }, [asset.data]);

  const beneficiaries = (participants.data?.participants ?? []).filter((p: any) => p.role === 'BENEFICIARY' && p.status === 'ACTIVE');
  const total = rows.reduce((s, r) => s + (Number(r.percentage) || 0), 0);
  const duplicate = new Set(rows.map((r) => r.beneficiaryId)).size !== rows.length;
  const invalid = total > 100 || duplicate || rows.some((r) => !r.beneficiaryId || !(Number(r.percentage) > 0));

  return (
    <Loaded state={asset}>
      {(a: any) => (
        <>
          <PageHeader title={a.label} subtitle={`${label(a.category)} · ${money(a.valuation, a.currency)}`} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Overview & ownership">
              <KeyValue items={[['Status', label(a.status)], ['Value', money(a.valuation, a.currency)], ['Registered', date(a.createdAt)], ['Details', a.details ? Object.entries(a.details).map(([k, v]) => `${label(k)}: ${v}`).join(' · ') : '—']]} />
              {a.blockchain && (
                <div className="mt-4 border-t border-zinc-800 pt-4">
                  <KeyValue items={[['Standard', a.blockchain.standard], ['Contract', <Hash key="c" value={a.blockchain.tokenAddress} />], ['Token ID', a.blockchain.tokenId ?? '—'], ['Chain', a.blockchain.chainId ?? '—']]} />
                </div>
              )}
            </Card>
            <Card title="Allocation" actions={<span className={`text-xs ${total === 100 ? 'text-emerald-400' : total > 100 ? 'text-red-400' : 'text-amber-400'}`}>{total}% of 100%</span>}>
              {beneficiaries.length === 0 && <Notice tone="info">Invite beneficiaries on the Participants page before allocating.</Notice>}
              <ul className="space-y-2">
                {rows.map((r, i) => (
                  <li key={i} className="grid gap-2 sm:grid-cols-[1fr_90px_auto]">
                    <Select aria-label="Beneficiary" value={r.beneficiaryId} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, beneficiaryId: e.target.value } : x)))}>
                      <option value="">Choose beneficiary</option>
                      {beneficiaries.map((b: any) => <option key={b.userId} value={b.userId}>{b.fullName ?? b.email}</option>)}
                    </Select>
                    <Input aria-label="Percentage" type="number" min="0.01" max="100" step="0.01" value={r.percentage} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, percentage: e.target.value } : x)))} />
                    <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</Button>
                    <Input aria-label="Instructions" className="sm:col-span-3" placeholder="Instructions (optional)" value={r.instructions} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, instructions: e.target.value } : x)))} />
                  </li>
                ))}
              </ul>
              {duplicate && <p className="mt-2 text-xs text-red-400">Each beneficiary can appear once.</p>}
              {total > 100 && <p className="mt-2 text-xs text-red-400">Allocations cannot exceed 100%.</p>}
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => setRows([...rows, { beneficiaryId: '', percentage: '', instructions: '' }])} disabled={beneficiaries.length === 0}>Add beneficiary</Button>
                <Button size="sm" disabled={invalid && rows.length > 0} loading={save.pending} onClick={() => save.run(() => api.put(`/assets/${a.id}/allocations`, { allocations: rows.map((r) => ({ beneficiaryId: r.beneficiaryId, percentage: Number(r.percentage), instructions: r.instructions || undefined })) })).then((r) => r && asset.reload())}>
                  Save allocation
                </Button>
              </div>
              <p className="mt-2 text-[11px] text-zinc-500">The server validates every allocation; the totals here are a convenience.</p>
              <ErrorNotice error={save.error} />
            </Card>
            <Card title="Ownership evidence" actions={<><input ref={file} type="file" className="sr-only" accept=".pdf,.docx,.png,.jpg,.jpeg,.txt" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f && (await upload.run(() => api.upload(`/assets/${a.id}/documents`, f)))) asset.reload(); }} /><Button size="sm" variant="secondary" loading={upload.pending} onClick={() => file.current?.click()}><Upload className="h-4 w-4" /> Upload</Button></>}>
              {a.documents.length === 0 ? <p className="text-sm text-zinc-500">No evidence uploaded.</p> : (
                <ul className="space-y-2 text-sm">
                  {a.documents.map((d: any) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                      {d.fileName} <StatusBadge status={d.status} />
                    </li>
                  ))}
                </ul>
              )}
              <ErrorNotice error={upload.error} />
            </Card>
            <Card title="Transfer">
              {a.transferCases.length === 0 ? (
                <p className="text-sm text-zinc-500">Transfer cases are opened by the executor after controlled release. {a.isDigital ? 'This asset can use the controlled digital transfer path.' : 'This asset will be coordinated through the external legal process.'}</p>
              ) : (
                <ul className="space-y-2 text-sm">{a.transferCases.map((t: any) => <li key={t.id}>{label(t.type)} <StatusBadge status={t.status} /></li>)}</ul>
              )}
            </Card>
          </div>
          <div className="mt-4">
            <ConfirmButton variant="danger" size="sm" title="Remove asset" message="Remove this asset and its allocations? This is recorded in the audit trail." confirmLabel="Remove" onConfirm={() => api.del(`/assets/${a.id}`).then(() => history.back())}>
              Remove asset
            </ConfirmButton>
          </div>
        </>
      )}
    </Loaded>
  );
}

// ───────────────────────── Participants ─────────────────────────

export function Participants() {
  const estateId = useEstateId();
  const data = useAsync(() => api.get(`/estates/${estateId}/participants`), [estateId]);
  const [form, setForm] = useState({ email: '', role: 'ADVOCATE' });
  const invite = useAction();
  const [sent, setSent] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Participants" subtitle="Advocates, witnesses, executors and beneficiaries receive a single-use invitation by email. Witnesses must be independent of you, your advocate and the beneficiaries." />
      <Card title="Invite a participant" className="mb-6">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setSent(null);
            if (await invite.run(() => api.post(`/estates/${estateId}/participants/invite`, form))) {
              setSent(`Invitation sent to ${form.email}.`);
              setForm({ ...form, email: '' });
              data.reload();
            }
          }}
        >
          <div className="min-w-[14rem] flex-1">
            <Field label="Email" required>{(id) => <Input id={id} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />}</Field>
          </div>
          <Field label="Role" required>
            {(id) => (
              <Select id={id} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {['ADVOCATE', 'WITNESS', 'EXECUTOR', 'BENEFICIARY'].map((r) => <option key={r} value={r}>{label(r)}</option>)}
              </Select>
            )}
          </Field>
          <Button type="submit" loading={invite.pending}>Send invitation</Button>
        </form>
        <div className="mt-3 space-y-2">
          {sent && <Notice tone="success">{sent}</Notice>}
          <ErrorNotice error={invite.error} />
        </div>
      </Card>
      <Loaded state={data}>
        {(d: any) => (
          <div className="space-y-6">
            <Card title="Participants">
              <Table
                head={['Name', 'Role', 'Identity', 'Status', 'Joined', '']}
                rows={d.participants.map((p: any) => [
                  <span key="n">{p.fullName ?? '—'}<span className="block text-xs text-zinc-500">{p.email}</span></span>,
                  <RoleBadge key="r" role={p.role} />,
                  <StatusBadge key="k" status={p.kycStatus} />,
                  <StatusBadge key="s" status={p.status} />,
                  date(p.joinedAt),
                  p.role !== 'TESTATOR' && p.status === 'ACTIVE' ? (
                    <ConfirmButton key="x" size="sm" variant="ghost" title="Revoke participant" message={`Revoke ${p.fullName ?? p.email} as ${label(p.role)}? Their access, release grants and pending attestations end immediately.`} confirmLabel="Revoke" onConfirm={() => api.del(`/estates/${estateId}/participants/${p.membershipId}`).then(data.reload)}>
                      Revoke
                    </ConfirmButton>
                  ) : null,
                ])}
              />
            </Card>
            <Card title="Pending invitations">
              <Table
                head={['Email', 'Role', 'Status', 'Expires', '']}
                empty={<p className="text-sm text-zinc-500">No pending invitations.</p>}
                rows={d.invitations.map((i: any) => [
                  i.email,
                  <RoleBadge key="r" role={i.role} />,
                  <StatusBadge key="s" status={i.status} />,
                  dateTime(i.expiresAt),
                  <ConfirmButton key="x" size="sm" variant="ghost" title="Revoke invitation" message={`Revoke the invitation for ${i.email}?`} confirmLabel="Revoke" onConfirm={() => api.del(`/estates/${estateId}/invitations/${i.id}`).then(data.reload)}>
                    Revoke
                  </ConfirmButton>,
                ])}
              />
            </Card>
          </div>
        )}
      </Loaded>
    </>
  );
}

// ───────────────────────── Documents ─────────────────────────

export function Documents({ categories = ['OTHER', 'IDENTITY', 'ASSET_EVIDENCE', 'WILL_PACKAGE'], title = 'Document vault' }: { categories?: string[]; title?: string }) {
  const estateId = useEstateId();
  const [items, setItems] = useState<any[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const docs = useAsync(async () => {
    const res = await api.get(`/estates/${estateId}/documents`, { limit: 25 });
    setItems(res.items);
    setCursor(res.nextCursor);
    return res;
  }, [estateId]);
  const [category, setCategory] = useState(categories[0]);
  const [drag, setDrag] = useState(false);
  const upload = useAction();
  const act = useAction();
  const [verify, setVerify] = useState<Record<string, any>>({});
  const file = useRef<HTMLInputElement>(null);
  const scanning = items.some((d) => d.status === 'SCANNING');
  useEffect(() => {
    if (!scanning) return;
    const t = setInterval(docs.reload, 2500);
    return () => clearInterval(t);
  }, [scanning, docs.reload]);

  const send = async (f?: File) => {
    if (f && (await upload.run(() => api.upload(`/estates/${estateId}/documents`, f, { category })))) docs.reload();
  };

  return (
    <>
      <PageHeader title={title} subtitle="Files are scanned, hashed with SHA-256 and encrypted with a per-document key. Storage locations are never exposed; downloads are authorised, integrity-checked and audited." />
      <Card className="mb-6">
        <div
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => (e.preventDefault(), setDrag(false), void send(e.dataTransfer.files[0]))}
          className={`flex flex-col items-center gap-3 rounded-lg border-2 border-dashed p-6 text-center ${drag ? 'border-emerald-500 bg-emerald-950/20' : 'border-zinc-800'}`}
        >
          <Upload className="h-6 w-6 text-zinc-500" aria-hidden />
          <p className="text-sm text-zinc-300">Drag a file here or browse. PDF, DOCX, PNG, JPG or TXT.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Document category" className="w-auto py-1.5 text-xs" value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => <option key={c} value={c}>{label(c)}</option>)}
            </Select>
            <input ref={file} type="file" className="sr-only" accept=".pdf,.docx,.png,.jpg,.jpeg,.txt" onChange={(e) => (void send(e.target.files?.[0]), (e.target.value = ''))} />
            <Button variant="secondary" loading={upload.pending} onClick={() => file.current?.click()}>Browse</Button>
          </div>
        </div>
        <div className="mt-3"><ErrorNotice error={upload.error} /></div>
      </Card>
      <ErrorNotice error={act.error} />
      <Loaded state={docs}>
        {() => (
          <Card>
            <Table
              head={['File', 'Category', 'Uploaded', 'Security scan', 'Integrity', '']}
              empty={<EmptyState title="No documents yet" />}
              rows={items.map((d) => [
                <span key="f">{d.fileName}<span className="block text-xs text-zinc-500">{bytes(d.sizeBytes)} · AES-256-GCM</span></span>,
                <span key="c">{label(d.category)}{d.sensitive && <span className="block text-[11px] text-amber-400">Sensitive · step-up to download</span>}</span>,
                dateTime(d.createdAt),
                <StatusBadge key="s" status={d.status} text={d.status === 'SCANNING' ? 'Scanning' : undefined} />,
                <span key="i">
                  <Hash value={d.sha256} />
                  {verify[d.id] && <span className={`block text-[11px] ${verify[d.id].verified ? 'text-emerald-400' : 'text-red-400'}`}>{verify[d.id].reason}</span>}
                </span>,
                <span key="a" className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label={`Download ${d.fileName}`} disabled={d.status !== 'AVAILABLE'} onClick={() => act.run(() => api.download(`/documents/${d.id}/download`))}>
                    <Download className="h-4 w-4" />
                  </Button>
                  <Button size="sm" variant="ghost" disabled={d.status !== 'AVAILABLE'} onClick={() => act.run(() => api.post(`/documents/${d.id}/verify`).then((r) => setVerify((v) => ({ ...v, [d.id]: r }))))}>
                    Verify
                  </Button>
                </span>,
              ])}
            />
            {cursor && <Button className="mt-3" size="sm" variant="secondary" onClick={() => api.get(`/estates/${estateId}/documents`, { limit: 25, cursor }).then((r) => (setItems((x) => [...x, ...r.items]), setCursor(r.nextCursor)))}>Load more</Button>}
          </Card>
        )}
      </Loaded>
    </>
  );
}

// ───────────────────────── Proof of life ─────────────────────────

export function ProofOfLife() {
  const estateId = useEstateId();
  const pol = useAsync(() => api.get(`/estates/${estateId}/proof-of-life`), [estateId]);
  const act = useAction();
  return (
    <>
      <PageHeader title="Proof of life" />
      <Notice tone="info">Proof-of-life checks help trigger verification workflows. Missing a check does not independently establish death.</Notice>
      <Loaded state={pol}>
        {(p: any) => (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card title="Status" actions={<StatusBadge status={p.status} />}>
              <KeyValue items={[['Last confirmed', dateTime(p.lastConfirmedAt)], ['Next check', dateTime(p.nextCheckAt)], ['Interval', `Every ${p.intervalDays} days`], ['Reminders', `Every ${p.reminderEveryDays} days when overdue`], ['Missed checks', p.missedChecksCount], ['Verification method', p.verificationMethod]]} />
              {p.status === 'PAUSED' ? (
                <p className="mt-4 text-sm text-zinc-400">Proof-of-life starts when your will is finalized.</p>
              ) : (
                <ConfirmButton title="Confirm proof of life" message="Confirm that you are active. This resets the schedule and closes any open inquiry." onConfirm={() => api.post(`/estates/${estateId}/proof-of-life/respond`).then(pol.reload)}>
                  I'm here — confirm
                </ConfirmButton>
              )}
              {p.status === 'UNDER_VERIFICATION' && <div className="mt-3"><Notice tone="warning">Your trusted participants were asked to contact you after missed check-ins. Confirming now closes the inquiry.</Notice></div>}
              <ErrorNotice error={act.error} />
            </Card>
            <Card title="History">
              {p.checks.length === 0 ? <p className="text-sm text-zinc-500">No checks yet.</p> : (
                <Timeline items={p.checks.map((c: any) => ({ title: `${label(c.status)} · ${label(c.channel)}`, at: `Scheduled ${dateTime(c.scheduledAt)}${c.respondedAt ? ` · responded ${dateTime(c.respondedAt)}` : ''}`, state: c.status === 'CONFIRMED' ? 'done' : c.status === 'MISSED' ? 'failed' : 'current' }))} />
              )}
            </Card>
          </div>
        )}
      </Loaded>
    </>
  );
}

// ───────────────────────── Rules / policy ─────────────────────────

const RULES: { key: string; label: string; type: 'bool' | 'int'; help: string }[] = [
  { key: 'requiredAdvocate', label: 'Advocate review required', type: 'bool', help: 'An independent advocate must acknowledge the version before finalization.' },
  { key: 'requiredWitnesses', label: 'Witnesses required', type: 'int', help: 'Accepted witness attestations required before finalization.' },
  { key: 'requireKyc', label: 'Identity verification required', type: 'bool', help: 'Testator and attestors need verified identity.' },
  { key: 'requireLegalDocument', label: 'Legal document required', type: 'bool', help: 'A scanned legal will package must be attached.' },
  { key: 'gracePeriodDays', label: 'Grace / challenge window (days)', type: 'int', help: 'Time after evidence is verified during which the activation can be challenged.' },
  { key: 'proofOfLifeDays', label: 'Proof-of-life interval (days)', type: 'int', help: 'How often you are asked to check in.' },
  { key: 'reminderEveryDays', label: 'Reminder interval (days)', type: 'int', help: 'Reminder cadence once a check-in is overdue.' },
  { key: 'escalateAfterMissedChecks', label: 'Escalate after missed checks', type: 'int', help: 'Trusted participants are asked to verify after this many missed checks.' },
  { key: 'minActivationEvidence', label: 'Activation evidence documents', type: 'int', help: 'Evidence required before an activation can be verified.' },
  { key: 'releaseGrantDays', label: 'Release access duration (days)', type: 'int', help: 'How long beneficiaries can access released resources.' },
  { key: 'transferRequiresGovernance', label: 'Digital transfers need a vote', type: 'bool', help: 'Blockchain-native transfers require a passed governance proposal.' },
];

const RULE_NAMES: Record<string, string> = { ...Object.fromEntries(RULES.map((r) => [r.key, r.label])), quorum: 'Approval quorum', threshold: 'Approval threshold', votingWindowDays: 'Voting window (days)', eligibleRoles: 'Who may vote' };

export function Rules() {
  const estateId = useEstateId();
  const policy = useAsync(() => api.get(`/estates/${estateId}/policy`), [estateId]);
  const [draft, setDraft] = useState<any>(null);
  const [changes, setChanges] = useState<any>(null);
  useEffect(() => {
    if (policy.data) setDraft(structuredClone(policy.data.rules));
  }, [policy.data]);
  const rules = policy.data?.rules;
  const flat = (p: any) => (p ? { ...p, quorum: p.approval.quorum, threshold: p.approval.threshold, votingWindowDays: p.approval.votingWindowDays, eligibleRoles: p.approval.eligibleRoles.join(', ') } : {});
  const before = flat(rules);
  const after = flat(draft);
  const diff = Object.keys(after).filter((k) => k !== 'approval' && JSON.stringify(before[k]) !== JSON.stringify(after[k]));

  return (
    <>
      <PageHeader title="Rules" subtitle={`Estate policy version ${policy.data?.version ?? '—'}. Policies are versioned: saving publishes a new version, and every decision records which version applied.`} />
      <Loaded state={policy}>
        {() =>
          draft && (
            <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
              <Card>
                <div className="grid gap-4 sm:grid-cols-2">
                  {RULES.map((r) => (
                    <Field key={r.key} label={r.label} hint={r.help}>
                      {(id) => (r.type === 'bool' ? <Select id={id} value={String(draft[r.key])} onChange={(e) => setDraft({ ...draft, [r.key]: e.target.value === 'true' })}><option value="true">Yes</option><option value="false">No</option></Select> : <Input id={id} type="number" min={0} value={draft[r.key]} onChange={(e) => setDraft({ ...draft, [r.key]: Number(e.target.value) })} />)}
                    </Field>
                  ))}
                  <Field label="Approval quorum" hint="Votes that must be cast.">{(id) => <Input id={id} type="number" min={1} value={draft.approval.quorum} onChange={(e) => setDraft({ ...draft, approval: { ...draft.approval, quorum: Number(e.target.value) } })} />}</Field>
                  <Field label="Approval threshold" hint="Votes in favour needed (≤ quorum).">{(id) => <Input id={id} type="number" min={1} value={draft.approval.threshold} onChange={(e) => setDraft({ ...draft, approval: { ...draft.approval, threshold: Number(e.target.value) } })} />}</Field>
                  <Field label="Voting window (days)">{(id) => <Input id={id} type="number" min={1} value={draft.approval.votingWindowDays} onChange={(e) => setDraft({ ...draft, approval: { ...draft.approval, votingWindowDays: Number(e.target.value) } })} />}</Field>
                  <fieldset className="space-y-1">
                    <legend className="text-xs font-medium text-zinc-300">Who may vote</legend>
                    {['ADVOCATE', 'EXECUTOR', 'BENEFICIARY', 'WITNESS'].map((r) => (
                      <label key={r} className="flex items-center gap-2 text-sm text-zinc-300">
                        <input type="checkbox" checked={draft.approval.eligibleRoles.includes(r)} onChange={(e) => setDraft({ ...draft, approval: { ...draft.approval, eligibleRoles: e.target.checked ? [...draft.approval.eligibleRoles, r] : draft.approval.eligibleRoles.filter((x: string) => x !== r) } })} />
                        {label(r)}
                      </label>
                    ))}
                  </fieldset>
                </div>
              </Card>
              <Card title="Changes">
                {diff.length === 0 ? <p className="text-sm text-zinc-500">No changes.</p> : (
                  <ul className="space-y-2 text-xs">
                    {diff.map((k) => (
                      <li key={k}><span className="text-zinc-300">{RULE_NAMES[k] ?? k}</span>: <span className="text-red-300 line-through">{String(before[k])}</span> → <span className="text-emerald-300">{String(after[k])}</span></li>
                    ))}
                  </ul>
                )}
                <div className="mt-4">
                  <ConfirmButton disabled={diff.length === 0} title="Publish policy change" message="Policy changes require re-verification and are recorded with before/after values." confirmLabel="Re-verify and publish" onConfirm={async () => { const res = await api.put(`/estates/${estateId}/policy`, draft, { stepUp: 'Change the estate policy' }); setChanges(res.changes); policy.reload(); }}>
                    Publish new version
                  </ConfirmButton>
                </div>
                {changes && <div className="mt-3"><Notice tone="success">Published. {Object.keys(changes).length} rule(s) changed.</Notice></div>}
              </Card>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

// ───────────────────────── Access grants ─────────────────────────

export function Access() {
  const estateId = useEstateId();
  const grants = useAsync(() => api.get(`/estates/${estateId}/access-grants`), [estateId]);
  return (
    <>
      <PageHeader title="Access" subtitle="Controlled-release grants: what is released, to whom, why, for how long and under which policy. Grants are scoped, time-limited and revocable." />
      <Loaded state={grants}>
        {(rows: any[]) => (
          <Card>
            <Table
              head={['Recipient', 'Resource', 'Scope', 'Reason', 'Expires', 'Status']}
              empty={<EmptyState title="No access grants" message="Grants are created during controlled release, after activation has been approved." />}
              rows={rows.map((g) => [g.recipientName ?? '—', label(g.resourceType), label(g.scope), <span key="r" className="text-xs">{g.reason}</span>, dateTime(g.expiresAt), <StatusBadge key="s" status={g.status} />])}
            />
          </Card>
        )}
      </Loaded>
    </>
  );
}

// ───────────────────────── Activity / audit ─────────────────────────

export function Activity() {
  const estateId = useEstateId();
  const [items, setItems] = useState<any[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [type, setType] = useState('');
  const page = useAsync(async () => {
    const res = await api.get(`/estates/${estateId}/audit`, { limit: 30, eventType: type || undefined });
    setItems(res.items);
    setCursor(res.nextCursor);
    return res;
  }, [estateId, type]);
  return (
    <>
      <PageHeader title="Activity" subtitle="The estate's tamper-evident audit trail. Each event is chained to the previous one by SHA-256; secrets and document content are never recorded." />
      <div className="mb-4 max-w-xs">
        <Input aria-label="Filter by event type" placeholder="Filter, e.g. VERSION_FINALIZED" value={type} onChange={(e) => setType(e.target.value.toUpperCase().trim())} />
      </div>
      <Loaded state={page}>
        {() => (
          <Card>
            {items.length === 0 ? <EmptyState title="No events" /> : (
              <Timeline items={items.map((e) => ({ title: label(e.eventType), state: /FAIL|DENIED|REJECT|QUARANTIN/.test(e.eventType) ? 'failed' : 'done', at: `${dateTime(e.occurredAt)} · ${e.actor?.fullName ?? e.actor?.email ?? 'System'} · ${label(e.resourceType)}`, detail: <span className="font-mono text-[10px] text-zinc-600">#{e.seq} {e.currentHash.slice(0, 16)}…</span> }))} />
            )}
            {cursor && <Button className="mt-4" size="sm" variant="secondary" onClick={() => api.get(`/estates/${estateId}/audit`, { limit: 30, cursor, eventType: type || undefined }).then((r) => (setItems((x) => [...x, ...r.items]), setCursor(r.nextCursor)))}>Load older</Button>}
          </Card>
        )}
      </Loaded>
    </>
  );
}
