import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Circle, Wallet } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { date, dateTime, label, remaining } from '../../lib/format';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Field, Input, KeyValue, Loaded, Notice, PageHeader, RoleBadge, Select, StatusBadge, Table, Textarea } from '../../ui';
import { homeFor } from '../../ui/Shell';
import { LinkedAccountsCard, PasskeysCard, PhoneVerification, SigningKeysCard, TwoStepCard } from './Security';

// ───────────────────────── Estate selection & onboarding ─────────────────────────

export function SelectEstate() {
  const { me, estates, selectEstate, refresh } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const create = useAction();
  const join = useAction();
  const invites = useAsync(() => api.get('/invitations'), []);
  const intended = me?.profile.intendedRole ?? null;
  const nonTestator = !!intended && intended !== 'TESTATOR';

  const steps = [
    { label: 'Account created and email verified', done: !!me?.emailVerified },
    { label: 'Identity verified (KYC)', done: me?.kyc.status === 'VERIFIED', to: '/verification' },
    { label: nonTestator ? `Accept an estate invitation as ${label(intended)}` : 'Estate created or joined', done: estates.length > 0, to: nonTestator ? '/invitations' : undefined },
  ];

  const joinCard = (
    <Card title={nonTestator ? `Join an estate as ${label(intended)}` : 'Join an estate by invitation'}>
      <p className="mb-3 text-sm text-zinc-400">
        {nonTestator
          ? `Your account is set up for the ${label(intended)} role. Accept an invitation sent to ${me?.email}, or paste an invitation token below.`
          : `Accept any invitation sent to ${me?.email} to act as Advocate, Witness, Executor, or Beneficiary.`}
      </p>
      <Loaded state={invites}>
        {(rows: any[]) =>
          rows.length > 0 ? (
            <ul className="mb-4 space-y-2">
              {rows.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 p-2.5 text-sm">
                  <span>
                    <span className="font-medium text-zinc-100">{i.estateName}</span>{' '}
                    <RoleBadge role={i.role} />
                    <span className="block text-xs text-zinc-500">Invited by {i.invitedByName ?? '—'} · expires {remaining(i.expiresAt)}</span>
                  </span>
                  <Button
                    size="sm"
                    loading={join.pending}
                    onClick={() =>
                      join.run(async () => {
                        const res = await api.post(`/invitations/by-id/${i.id}/accept`);
                        await refresh();
                        selectEstate(res.estateId);
                        navigate(homeFor(res.role));
                      })
                    }
                  >
                    Accept & open
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-xs text-zinc-500">No pending invitations for {me?.email} yet. Ask the estate's Testator or Advocate to send an invitation.</p>
          )
        }
      </Loaded>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (ev) => {
          ev.preventDefault();
          const raw = inviteToken.trim();
          const tok = /token=([0-9a-fA-F]+)/.exec(raw)?.[1] ?? raw;
          if (!tok) return;
          const res = await join.run(() => api.post(`/invitations/${encodeURIComponent(tok)}/accept`));
          if (res) {
            await refresh();
            selectEstate(res.estateId);
            navigate(homeFor(res.role));
          }
        }}
      >
        <Field label="Have an invitation link or token?">
          {(id) => <Input id={id} value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} placeholder="Paste invitation token or link" />}
        </Field>
        <Button type="submit" variant="secondary" loading={join.pending} disabled={!inviteToken.trim()}>
          Join estate
        </Button>
      </form>
      <ErrorNotice error={join.error} />
    </Card>
  );

  const createCard = (
    <Card title={nonTestator ? 'Or create your own estate (as Testator)' : 'Create an estate'}>
      <form
        className="space-y-3"
        onSubmit={async (ev) => {
          ev.preventDefault();
          const estate = await create.run(() => api.post('/estates', { name, description: description || undefined }));
          if (estate) {
            await refresh();
            selectEstate(estate.id);
            navigate('/testator');
          }
        }}
      >
        <Field label="Estate name" required>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} placeholder="e.g. The Sharma Family Estate" />}
        </Field>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />}
        </Field>
        <ErrorNotice error={create.error} />
        <Button type="submit" variant={nonTestator ? 'secondary' : 'primary'} loading={create.pending} disabled={!name.trim()}>
          Create estate
        </Button>
        <p className="text-xs text-zinc-500">Creates a new estate where you are the Testator. A default policy (advocate review, two witnesses, 30-day grace period) is created and can be changed later.</p>
      </form>
    </Card>
  );

  return (
    <>
      <PageHeader
        title="Your estates"
        subtitle={intended ? <>Registered primary role: <RoleBadge role={intended} />. Choose an estate workspace or join via invitation.</> : 'Choose the estate and role you want to work in, create your own estate, or accept an invitation.'}
      />
      {steps.some((s) => !s.done) && (
        <Card title="Getting started" className="mb-6">
          <ol className="space-y-2">
            {steps.map((s) => (
              <li key={s.label} className="flex items-center gap-2 text-sm">
                {s.done ? <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden /> : <Circle className="h-4 w-4 text-zinc-600" aria-hidden />}
                <span className={s.done ? 'text-zinc-400' : 'text-zinc-100'}>{s.label}</span>
                {!s.done && s.to && (
                  <Link to={s.to} className="text-xs text-emerald-400 hover:underline">
                    Start
                  </Link>
                )}
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-zinc-500">Authentication proves you control this account. Identity verification confirms who you are in the real world. Authorization decides what you may do in each estate.</p>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {estates.map((e) => (
          <Card key={e.id} title={e.name} actions={<StatusBadge status={e.status} />}>
            <p className="mb-3 text-sm text-zinc-400">{e.description || 'No description'}</p>
            <div className="mb-4 flex flex-wrap gap-1.5">
              {e.roles.map((r) => (
                <RoleBadge key={r} role={r} />
              ))}
              {e.will && <StatusBadge status={e.will.status} text={`Will: ${label(e.will.status)}`} />}
            </div>
            <div className="flex flex-wrap gap-2">
              {e.roles.map((r) => (
                <Button
                  key={r}
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    selectEstate(e.id);
                    navigate(homeFor(r));
                  }}
                >
                  Open as {label(r)}
                </Button>
              ))}
            </div>
          </Card>
        ))}
        {nonTestator ? (
          <>
            {joinCard}
            {createCard}
          </>
        ) : (
          <>
            {createCard}
            {joinCard}
          </>
        )}
      </div>
      {me?.isPlatformAdmin && (
        <p className="mt-6 text-sm">
          <Link to="/admin" className="text-emerald-400 hover:underline">
            Open the platform administration console
          </Link>
        </p>
      )}
    </>
  );
}

// ───────────────────────── Invitations ─────────────────────────

export function Invitations() {
  const { refresh, selectEstate } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const invites = useAsync(() => api.get('/invitations'), []);
  const act = useAction();
  const [accepted, setAccepted] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    window.history.replaceState(null, '', '/invitations');
    void act.run(async () => {
      const res = await api.post(`/invitations/${encodeURIComponent(token)}/accept`);
      await refresh();
      setAccepted(`You joined the estate as ${label(res.role)}.`);
      selectEstate(res.estateId);
      invites.reload();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <>
      <PageHeader title="Invitations" subtitle="Invitations are single-use, expire, and can only be accepted by the verified email address they were sent to." />
      {accepted && <Notice tone="success">{accepted}</Notice>}
      <ErrorNotice error={act.error} />
      <Card className="mt-4">
        <Loaded state={invites}>
          {(rows: any[]) =>
            rows.length === 0 ? (
              <EmptyState title="No pending invitations" message="When someone invites you to an estate, it appears here." />
            ) : (
              <Table
                head={['Estate', 'Invited by', 'Role', 'Expires', '']}
                rows={rows.map((i) => [
                  i.estateName,
                  i.invitedByName ?? '—',
                  <RoleBadge key="r" role={i.role} />,
                  remaining(i.expiresAt),
                  <div key="a" className="flex gap-2">
                    <Button
                      size="sm"
                      loading={act.pending}
                      onClick={() =>
                        act.run(async () => {
                          const res = await api.post(`/invitations/by-id/${i.id}/accept`);
                          await refresh();
                          selectEstate(res.estateId);
                          navigate(homeFor(res.role));
                        })
                      }
                    >
                      Accept
                    </Button>
                    <ConfirmButton size="sm" variant="ghost" title="Decline invitation" message={`Decline the ${label(i.role)} invitation for ${i.estateName}?`} confirmLabel="Decline" onConfirm={() => api.post(`/invitations/by-id/${i.id}/decline`).then(invites.reload)}>
                      Decline
                    </ConfirmButton>
                  </div>,
                ])}
              />
            )
          }
        </Loaded>
      </Card>
    </>
  );
}

// ───────────────────────── Notifications ─────────────────────────

const CATEGORIES = ['SECURITY', 'WILL', 'VERIFICATION', 'WITNESS', 'GOVERNANCE', 'PROOF_OF_LIFE', 'INHERITANCE', 'ASSET', 'SYSTEM'];

export function Notifications() {
  const [filter, setFilter] = useState({ unread: false, category: '' });
  const [items, setItems] = useState<any[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const page = useAsync(async () => {
    const res = await api.get('/notifications', { limit: 20, unread: filter.unread || undefined, category: filter.category || undefined });
    setItems(res.items);
    setCursor(res.nextCursor);
    return res;
  }, [filter.unread, filter.category]);
  const more = useAction();

  return (
    <>
      <PageHeader title="Notifications" subtitle="Notifications contain no will content or personal details; open the linked page to see more." actions={<Button variant="secondary" onClick={() => api.post('/notifications/read-all').then(page.reload)}>Mark all read</Button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <Button size="sm" variant={filter.unread ? 'secondary' : 'ghost'} aria-pressed={filter.unread} onClick={() => setFilter({ ...filter, unread: !filter.unread })}>
          Unread only
        </Button>
        <Select aria-label="Category" className="w-auto py-1 text-xs" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {label(c)}
            </option>
          ))}
        </Select>
      </div>
      <Loaded state={page}>
        {() =>
          items.length === 0 ? (
            <EmptyState title="You're all caught up" />
          ) : (
            <ul className="space-y-2">
              {items.map((n) => (
                <li key={n.id} className={`rounded-lg border p-4 ${n.readAt ? 'border-[#232936] bg-[#15181F]' : 'border-emerald-900/60 bg-emerald-950/20'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={n.category} text={label(n.category)} tone={n.priority === 'CRITICAL' ? 'danger' : n.priority === 'HIGH' ? 'warning' : 'neutral'} />
                    {!n.readAt && <span className="text-[11px] text-emerald-400">Unread</span>}
                    <span className="ml-auto text-[11px] text-zinc-500">{dateTime(n.createdAt)}</span>
                  </div>
                  <p className="mt-2 text-sm font-medium text-zinc-100">{n.subject}</p>
                  <p className="text-sm text-zinc-400">{n.message}</p>
                  <div className="mt-2 flex gap-3 text-xs">
                    {n.linkPath && (
                      <Link to={n.linkPath} className="text-emerald-400 hover:underline" onClick={() => !n.readAt && void api.post(`/notifications/${n.id}/read`)}>
                        Open
                      </Link>
                    )}
                    {!n.readAt && (
                      <button className="text-zinc-400 hover:text-white" onClick={() => api.post(`/notifications/${n.id}/read`).then(() => setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x))))}>
                        Mark read
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
      {cursor && (
        <Button
          className="mt-4"
          variant="secondary"
          loading={more.pending}
          onClick={() =>
            more.run(async () => {
              const res = await api.get('/notifications', { limit: 20, cursor, unread: filter.unread || undefined, category: filter.category || undefined });
              setItems((xs) => [...xs, ...res.items]);
              setCursor(res.nextCursor);
            })
          }
        >
          Load more
        </Button>
      )}
    </>
  );
}

// ───────────────────────── Profile, identity & wallets ─────────────────────────

declare global {
  interface Window {
    ethereum?: { request(args: { method: string; params?: unknown[] }): Promise<any> };
  }
}

export function KycCard() {
  const { me } = useAuth();
  const status = useAsync(() => api.get('/kyc/status'), []);
  const act = useAction();
  const s = status.data?.status ?? me?.kyc.status;
  return (
    <Card title="Identity verification (KYC)" actions={<StatusBadge status={s} />}>
      <p className="mb-3 text-sm text-zinc-400">Has your real-world identity been verified? Many estate policies require this before you can finalize a will or attest as a witness.</p>
      {status.data && <KeyValue items={[['Provider', status.data.provider ?? '—'], ['Verified', date(status.data.verifiedAt)], ['Expires', date(status.data.expiresAt)], ['Reference', <span key="r" className="font-mono text-xs">{status.data.providerReference ?? '—'}</span>]]} />}
      <div className="mt-4 flex flex-wrap gap-2">
        {(s === 'NOT_STARTED' || s === 'REJECTED' || s === 'EXPIRED') && (
          <Button loading={act.pending} onClick={() => act.run(() => api.post('/kyc/start').then(status.reload))}>
            Start verification
          </Button>
        )}
        {s === 'PENDING' && <p className="text-sm text-zinc-400">Your identity verification is submitted and awaiting review.</p>}
      </div>
      <ErrorNotice error={act.error} />
    </Card>
  );
}

function WalletCard() {
  const { me, refresh } = useAuth();
  const act = useAction();
  const hasWallet = typeof window !== 'undefined' && !!window.ethereum;
  return (
    <Card title="Wallets" actions={<Wallet className="h-4 w-4 text-zinc-500" aria-hidden />}>
      <p className="mb-3 text-sm text-zinc-400">Optional. Linking proves you control a wallet by signing a one-time message; it never authorises a transaction. DecentraWill never asks for, stores or sees a private key.</p>
      {me?.wallets.length ? (
        <ul className="mb-3 space-y-2">
          {me.wallets.map((w) => (
            <li key={w.address} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 p-2">
              <span className="font-mono text-xs">{w.address}</span>
              <span className="flex items-center gap-2">
                <StatusBadge status="VERIFIED" text="Ownership verified" />
                <ConfirmButton size="sm" variant="ghost" title="Unlink wallet" message="Unlink this wallet? Transfers to it can no longer be authorised." confirmLabel="Unlink" onConfirm={() => api.del(`/wallets/${w.address}`, { stepUp: 'Unlink a wallet' }).then(refresh)}>
                  Unlink
                </ConfirmButton>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-zinc-500">No wallet linked.</p>
      )}
      {hasWallet ? (
        <Button
          variant="secondary"
          loading={act.pending}
          onClick={() =>
            act.run(async () => {
              const [address] = await window.ethereum!.request({ method: 'eth_requestAccounts' });
              const { message } = await api.post('/wallets/nonce', { walletAddress: address });
              const signature = await window.ethereum!.request({ method: 'personal_sign', params: [message, address] });
              await api.post('/wallets/connect', { walletAddress: address, message, signature });
              await refresh();
            })
          }
        >
          Connect wallet
        </Button>
      ) : (
        <p className="text-xs text-zinc-500">No browser wallet detected. Install a wallet extension to link one.</p>
      )}
      <ErrorNotice error={act.error} />
    </Card>
  );
}

export function Profile() {
  const { me, refresh } = useAuth();
  const [form, setForm] = useState({ fullName: me?.profile.fullName ?? '', phone: me?.profile.phone ?? '', address: me?.profile.address ?? '' });
  const save = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader title="Profile & identity" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Personal details">
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setSaved(false);
              if (await save.run(() => api.patch('/auth/me', { fullName: form.fullName, phone: form.phone || undefined, address: form.address || undefined }))) {
                await refresh();
                setSaved(true);
              }
            }}
          >
            <Field label="Email">{(id) => <Input id={id} value={me?.email ?? ''} disabled />}</Field>
            <Field label="Full legal name" required>
              {(id) => <Input id={id} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required />}
            </Field>
            <Field label="Phone" hint="International format, e.g. +14155550100. Changing it requires verifying again.">{(id) => <Input id={id} type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />}</Field>
            <PhoneVerification />
            <Field label="Address">{(id) => <Textarea id={id} rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />}</Field>
            <ErrorNotice error={save.error} />
            {saved && <Notice tone="success">Saved.</Notice>}
            <Button type="submit" loading={save.pending}>
              Save
            </Button>
          </form>
        </Card>
        <div className="space-y-4">
          <KycCard />
          <WalletCard />
          <Card title="Roles & estates">
            {me?.memberships.length ? (
              <ul className="space-y-2 text-sm">
                {me.memberships.map((m) => (
                  <li key={`${m.estateId}:${m.role}`} className="flex items-center justify-between gap-2">
                    <span>{m.estateName}</span>
                    <RoleBadge role={m.role} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-500">You are not a participant in any estate yet.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

// ───────────────────────── Security settings ─────────────────────────

export function Settings() {
  const navigate = useNavigate();
  const sessions = useAsync(() => api.get('/auth/sessions'), []);
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const change = useAction();
  const [changed, setChanged] = useState(false);
  return (
    <>
      <PageHeader title="Security settings" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Change password">
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await change.run(() => api.post('/auth/change-password', pw))) {
                setChanged(true);
                setPw({ currentPassword: '', newPassword: '' });
                sessions.reload();
              }
            }}
          >
            <Field label="Current password" required>
              {(id) => <Input id={id} type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} required />}
            </Field>
            <Field label="New password" required hint="At least 10 characters with a letter and a digit.">
              {(id) => <Input id={id} type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} required minLength={10} />}
            </Field>
            <ErrorNotice error={change.error} />
            {changed && <Notice tone="success">Password changed. Your other sessions were signed out.</Notice>}
            <Button type="submit" loading={change.pending}>
              Change password
            </Button>
          </form>
          <p className="mt-4 text-xs text-zinc-500">Sensitive actions ask you to re-verify with a passkey, your authenticator app, your password, or a one-time code by email or SMS.</p>
        </Card>
        <TwoStepCard />
        <PasskeysCard />
        <SigningKeysCard />
        <LinkedAccountsCard />
        <Card title="Sessions & devices" actions={<ConfirmButton size="sm" variant="secondary" title="Sign out other sessions" message="Sign out every other device and browser?" onConfirm={() => api.post('/auth/sessions/revoke-others').then(sessions.reload)}>Sign out others</ConfirmButton>}>
          <Loaded state={sessions}>
            {(rows: any[]) => (
              <ul className="space-y-2">
                {rows.map((s) => (
                  <li key={s.id} className="rounded-lg border border-zinc-800 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-zinc-200">{s.userAgent ?? 'Unknown device'}</span>
                      {s.current ? (
                        <StatusBadge status="ACTIVE" text="This session" />
                      ) : (
                        <ConfirmButton size="sm" variant="ghost" title="Revoke session" message="Sign this session out?" confirmLabel="Revoke" onConfirm={() => api.del(`/auth/sessions/${s.id}`).then(sessions.reload)}>
                          Revoke
                        </ConfirmButton>
                      )}
                    </div>
                    <p className="mt-1 text-zinc-500">
                      {s.ipAddress ?? '—'} · signed in {dateTime(s.createdAt)} · last used {dateTime(s.lastUsedAt)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Loaded>
          <Button className="mt-3" variant="ghost" size="sm" onClick={() => navigate('/testator/activity')}>
            View login & security activity
          </Button>
        </Card>
      </div>
    </>
  );
}

// ───────────────────────── Verification center ─────────────────────────

export function Verification() {
  const { estate, role, roles } = useAuth();
  const manager = roles.includes('TESTATOR') || roles.includes('ADVOCATE');
  const will = useAsync(() => (estate && manager ? api.get(`/estates/${estate.id}/will`) : Promise.resolve(null)), [estate?.id, manager]);
  const current = will.data?.versions?.[0];
  const readiness = useAsync(() => (current && !current.immutable ? api.get(`/versions/${current.id}/readiness`) : Promise.resolve(null)), [current?.id]);
  const pol = useAsync(() => (estate && manager ? api.get(`/estates/${estate.id}/proof-of-life`).catch(() => null) : Promise.resolve(null)), [estate?.id, manager]);
  const cases = useAsync(() => (estate && (manager || roles.includes('EXECUTOR')) ? api.get(`/estates/${estate.id}/verification-cases`) : Promise.resolve([])), [estate?.id]);

  return (
    <>
      <PageHeader title="Verification center" subtitle="Each layer of verification, its status, who is responsible and what happens next." />
      <div className="grid gap-4 lg:grid-cols-2">
        <KycCard />
        {manager && estate && (
          <Card title="Will verification" actions={current && <StatusBadge status={current.status} />}>
            <Loaded state={will}>
              {(w: any) =>
                !w?.will ? (
                  <EmptyState title="No will yet" action={role === 'TESTATOR' && <Link to="/testator/will/builder" className="text-sm text-emerald-400">Start your will</Link>} />
                ) : current?.immutable ? (
                  <KeyValue items={[['Version', `v${current.versionNo}`], ['Status', <StatusBadge key="s" status={current.status} />], ['SHA-256', <span key="h" className="break-all font-mono text-xs">{current.sha256}</span>], ['Blockchain proof', <StatusBadge key="b" status={current.blockchain.status} />]]} />
                ) : (
                  <Loaded state={readiness}>
                    {(r: any) =>
                      r ? (
                        <ul className="space-y-2">
                          {r.requirements.map((q: any) => (
                            <li key={q.key} className="flex items-start gap-2 text-sm">
                              {q.satisfied ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden />}
                              <span>
                                <span className="text-zinc-100">{q.label}</span>
                                <span className="block text-xs text-zinc-500">{q.detail}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-zinc-400">No draft in progress.</p>
                      )
                    }
                  </Loaded>
                )
              }
            </Loaded>
          </Card>
        )}
        {manager && pol.data && (
          <Card title="Proof of life" actions={<StatusBadge status={pol.data.status} />}>
            <KeyValue items={[['Last confirmed', dateTime(pol.data.lastConfirmedAt)], ['Next check', date(pol.data.nextCheckAt)], ['Missed checks', pol.data.missedChecksCount]]} />
            <p className="mt-3 text-xs text-zinc-500">{pol.data.notice}</p>
          </Card>
        )}
        {(cases.data?.length ?? 0) > 0 && (
          <Card title="Verification cases">
            <Table head={['Type', 'Status', 'Opened', 'Notes']} rows={cases.data!.map((c: any) => [label(c.type), <StatusBadge key="s" status={c.status} />, date(c.createdAt), <span key="n" className="text-xs">{c.notes}</span>])} />
          </Card>
        )}
      </div>
    </>
  );
}

// ───────────────────────── Governance ─────────────────────────

export function Governance() {
  const { estate, roles } = useAuth();
  const proposals = useAsync(() => (estate ? api.get(`/estates/${estate.id}/proposals`) : Promise.resolve([])), [estate?.id]);
  const [form, setForm] = useState({ title: '', description: '' });
  const create = useAction();
  const canPropose = roles.some((r) => ['TESTATOR', 'ADVOCATE', 'EXECUTOR'].includes(r));

  return (
    <>
      <PageHeader title="Governance" subtitle="Only explicitly authorised estate participants vote, under the policy in force when the proposal opened. A passed vote authorises a workflow step; it is not a legal ruling." />
      <Loaded state={proposals}>
        {(list: any[]) =>
          list.length === 0 ? (
            <EmptyState title="No proposals" message="Activation and transfer approvals appear here when their workflows reach the voting stage." />
          ) : (
            <div className="space-y-4">
              {list.map((p) => (
                <ProposalCard key={p.id} p={p} onChange={proposals.reload} />
              ))}
            </div>
          )
        }
      </Loaded>
      {canPropose && estate && (
        <Card title="Open a general proposal" className="mt-6">
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await create.run(() => api.post(`/estates/${estate.id}/proposals`, form))) {
                setForm({ title: '', description: '' });
                proposals.reload();
              }
            }}
          >
            <Field label="Title" required>
              {(id) => <Input id={id} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={200} />}
            </Field>
            <Field label="Purpose" required>
              {(id) => <Textarea id={id} rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required />}
            </Field>
            <ErrorNotice error={create.error} />
            <Button type="submit" loading={create.pending}>
              Open proposal
            </Button>
          </form>
        </Card>
      )}
    </>
  );
}

function ProposalCard({ p, onChange }: { p: any; onChange: () => void }) {
  const vote = useAction();
  const cast = p.votesFor + p.votesAgainst + p.votesAbstain;
  return (
    <Card title={p.title} actions={<><StatusBadge status={p.status} />{p.highImpact && <StatusBadge status="HIGH" text="High impact" />}</>}>
      <p className="mb-4 text-sm text-zinc-400">{p.description}</p>
      <KeyValue
        items={[
          ['Type', label(p.type)],
          ['Created', dateTime(p.createdAt)],
          ['Deadline', `${dateTime(p.expiresAt)} (${remaining(p.expiresAt)})`],
          ['Eligible', `${p.eligibleVoters} participant(s): ${p.eligibleRoles.map(label).join(', ')}`],
          ['Quorum', `${cast} of ${p.quorum} votes cast`],
          ['Threshold', `${p.votesFor} of ${p.threshold} votes in favour needed`],
          ['Tally', `${p.votesFor} for · ${p.votesAgainst} against · ${p.votesAbstain} abstain`],
          ['Your vote', p.myVote ? label(p.myVote.choice) : p.canVote ? 'Not voted' : 'Not eligible'],
        ]}
      />
      {p.resolution && <p className="mt-3 text-xs text-zinc-500">{p.resolution}</p>}
      {p.canVote && (
        <div className="mt-4 flex flex-wrap gap-2">
          {(['FOR', 'AGAINST', 'ABSTAIN'] as const).map((choice) => (
            <ConfirmButton
              key={choice}
              size="sm"
              variant={choice === 'FOR' ? 'primary' : choice === 'AGAINST' ? 'danger' : 'secondary'}
              title={`Vote ${label(choice)}`}
              message={<>You are voting <strong>{label(choice)}</strong> on “{p.title}”. Votes cannot be changed.{p.requiresStepUp && ' This is a high-impact proposal: you will be asked to re-verify.'}</>}
              confirmLabel={`Vote ${label(choice)}`}
              onConfirm={() => api.post(`/proposals/${p.id}/vote`, { choice }, { idempotent: true, stepUp: p.requiresStepUp ? 'Cast a high-impact governance vote' : undefined }).then(onChange)}
            >
              {label(choice)}
            </ConfirmButton>
          ))}
        </div>
      )}
      {p.votes && p.votes.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-zinc-400">Votes ({p.votes.length})</summary>
          <ul className="mt-2 space-y-1 text-xs text-zinc-400">
            {p.votes.map((v: any) => (
              <li key={v.voter.id}>
                {v.voter.fullName ?? 'Participant'} ({label(v.role)}): {label(v.choice)} · {dateTime(v.castAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ErrorNotice error={vote.error} />
    </Card>
  );
}

// ───────────────────────── Tasks ─────────────────────────

export function Tasks() {
  const { estate } = useAuth();
  const tasks = useAsync(() => api.get('/tasks', { estateId: estate?.id, limit: 50 }), [estate?.id]);
  const [reject, setReject] = useState<Record<string, string>>({});
  return (
    <>
      <PageHeader title="Tasks" subtitle="Open workflow tasks assigned to your role in this estate. Attestation tasks are completed from the will review screen." />
      <Loaded state={tasks}>
        {(page: any) =>
          page.items.length === 0 ? (
            <EmptyState title="No open tasks" />
          ) : (
            <div className="space-y-3">
              {page.items.map((t: any) => {
                const attestation = ['ADVOCATE_REVIEW', 'WITNESS_ATTESTATION'].includes(t.type);
                return (
                  <Card key={t.id} title={t.title} actions={<StatusBadge status={t.status} />}>
                    <p className="text-xs text-zinc-500">
                      {t.workflowInstance.estate.name} · {label(t.workflowInstance.type)} · assigned to {label(t.assignedRole)} · created {dateTime(t.createdAt)}
                    </p>
                    {attestation ? (
                      <Link to={t.type === 'WITNESS_ATTESTATION' ? `/witness/attest/${t.workflowInstance.refId}` : `/advocate/review/${t.workflowInstance.refId}`} className="mt-3 inline-block text-sm text-emerald-400 hover:underline">
                        Review and attest
                      </Link>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <ConfirmButton size="sm" title="Approve task" message={`Approve “${t.title}”? A task can be decided only once.`} confirmLabel="Approve" onConfirm={() => api.post(`/tasks/${t.id}/approve`, {}, { idempotent: true }).then(tasks.reload)}>
                          Approve
                        </ConfirmButton>
                        <Input aria-label="Rejection reason" placeholder="Reason to reject" className="w-56 py-1 text-xs" value={reject[t.id] ?? ''} onChange={(e) => setReject({ ...reject, [t.id]: e.target.value })} />
                        <ConfirmButton size="sm" variant="danger" disabled={!reject[t.id]?.trim()} title="Reject task" message="Rejecting a task stops its workflow." confirmLabel="Reject" onConfirm={() => api.post(`/tasks/${t.id}/reject`, { reason: reject[t.id] }).then(tasks.reload)}>
                          Reject
                        </ConfirmButton>
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          )
        }
      </Loaded>
    </>
  );
}

export function NotFound() {
  return <EmptyState title="Page not found" message="This page does not exist or you do not have access to it." action={<Link to="/" className="text-sm text-emerald-400">Go home</Link>} />;
}
