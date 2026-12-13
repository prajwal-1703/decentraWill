import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label } from '../../lib/format';
import { createPasskey, passkeysSupported } from '../../lib/webauthn';
import { createAndStoreSigningKey, deleteLocalSigningKey, digitalSigningSupported } from '../../lib/signing';
import { Role } from '../../lib/types';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Field, Hash, Input, Loaded, Notice, PageHeader, StatusBadge } from '../../ui';
import { homeFor } from '../../ui/Shell';
import { startOAuth } from '../public/Auth';

// ───────────────────────── Authenticator app (TOTP) ─────────────────────────

export function TwoStepCard() {
  const { me, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const act = useAction();
  const enabled = me?.security.totpEnabled;

  const showCodes = (list: string[]) => (setCodes(list), setSetup(null), setCode(''), refresh());

  return (
    <Card title="Two-step sign-in" actions={<StatusBadge status={enabled ? 'ACTIVE' : 'NOT_STARTED'} text={enabled ? 'On' : 'Off'} />}>
      <p className="text-sm text-zinc-400">With an authenticator app (Google Authenticator, 1Password, Aegis…), signing in with a password also needs a 6-digit code from your device.</p>

      {codes && (
        <div className="mt-4 space-y-2">
          <Notice tone="warning">Save these recovery codes somewhere safe. Each works once if you lose your device. They are shown only now.</Notice>
          <ul className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-900 p-3 font-mono text-sm" aria-label="Recovery codes">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <Button size="sm" variant="secondary" onClick={() => setCodes(null)}>
            I saved them
          </Button>
        </div>
      )}

      {!enabled && !setup && (
        <Button className="mt-4" loading={act.pending} onClick={() => act.run(async () => setSetup(await api.post('/auth/mfa/totp/setup', undefined, { stepUp: 'Set up two-step sign-in' })))}>
          Set up authenticator app
        </Button>
      )}

      {setup && (
        <form
          className="mt-4 space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await act.run(() => api.post('/auth/mfa/totp/enable', { code: code.trim() }));
            if (res) showCodes(res.recoveryCodes);
          }}
        >
          <p className="text-sm text-zinc-300">
            Add this account in your app: open the{' '}
            <a className="text-emerald-400 underline" href={setup.otpauthUrl}>
              setup link
            </a>{' '}
            on this device, or type the key manually.
          </p>
          <p className="break-all rounded-lg bg-zinc-900 p-3 font-mono text-sm tracking-wider text-white" aria-label="Setup key">
            {setup.secret.match(/.{1,4}/g)?.join(' ')}
          </p>
          <Field label="Code from the app" required>
            {(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required />}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" loading={act.pending}>
              Turn on
            </Button>
            <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {enabled && !codes && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-zinc-400">{me?.security.recoveryCodesRemaining} recovery codes left.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={act.pending} onClick={() => act.run(async () => showCodes((await api.post('/auth/mfa/recovery-codes', undefined, { stepUp: 'Replace recovery codes' })).recoveryCodes))}>
              New recovery codes
            </Button>
            <ConfirmButton size="sm" variant="ghost" title="Turn off two-step sign-in" message="Signing in will need only your password (or a passkey)." confirmLabel="Turn off" onConfirm={() => api.post('/auth/mfa/totp/disable', undefined, { stepUp: 'Turn off two-step sign-in' }).then(refresh)}>
              Turn off
            </ConfirmButton>
          </div>
        </div>
      )}
      <ErrorNotice error={act.error} />
    </Card>
  );
}

// ───────────────────────── Passkeys ─────────────────────────

export function PasskeysCard() {
  const { refresh } = useAuth();
  const list = useAsync(() => api.get<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }[]>('/auth/passkeys'), []);
  const [name, setName] = useState('');
  const act = useAction();
  const supported = passkeysSupported();

  const add = () =>
    act.run(async () => {
      const options = await api.post('/auth/passkeys/register-options', undefined, { stepUp: 'Add a passkey' });
      let response;
      try {
        response = await createPasskey(options);
      } catch {
        throw new ApiError(400, 'PASSKEY_CANCELLED', 'The passkey was not created (cancelled, timed out, or already registered on this device).');
      }
      await api.post('/auth/passkeys/register', { response, name: name.trim() || undefined });
      setName('');
      list.reload();
      await refresh();
    });

  return (
    <Card title="Passkeys">
      <p className="text-sm text-zinc-400">Sign in with your fingerprint, face or device PIN instead of a password. A passkey also counts as two-step verification.</p>
      <Loaded state={list}>
        {(rows) =>
          rows.length ? (
            <ul className="mt-3 space-y-2">
              {rows.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 p-3 text-sm">
                  <span>
                    <span className="text-zinc-200">{p.name}</span>
                    <span className="block text-xs text-zinc-500">
                      Added {dateTime(p.createdAt)} · {p.lastUsedAt ? `last used ${dateTime(p.lastUsedAt)}` : 'never used'}
                    </span>
                  </span>
                  <ConfirmButton size="sm" variant="ghost" title="Remove passkey" message={`Remove "${p.name}"? It will no longer sign you in.`} confirmLabel="Remove" onConfirm={() => api.del(`/auth/passkeys/${p.id}`, { stepUp: 'Remove a passkey' }).then(() => (list.reload(), refresh()))}>
                    Remove
                  </ConfirmButton>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-zinc-500">No passkeys yet.</p>
          )
        }
      </Loaded>
      {supported ? (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <Field label="Name (optional)">{(id) => <Input id={id} value={name} maxLength={60} placeholder="e.g. Work laptop" onChange={(e) => setName(e.target.value)} />}</Field>
          <Button loading={act.pending} onClick={add}>
            Add a passkey
          </Button>
        </div>
      ) : (
        <div className="mt-3">
          <Notice tone="info">This browser does not support passkeys.</Notice>
        </div>
      )}
      <ErrorNotice error={act.error} />
    </Card>
  );
}

// ───────────────────────── Digital signing keys (ECDSA P-256) ─────────────────────────

export function SigningKeysCard() {
  const { refresh } = useAuth();
  const list = useAsync(() => api.get<{ id: string; label: string; algorithm: string; fingerprint: string; createdAt: string; lastUsedAt: string | null }[]>('/auth/signing-keys'), []);
  const [labelText, setLabelText] = useState('');
  const act = useAction();
  const supported = digitalSigningSupported();

  const add = () =>
    act.run(async () => {
      const { publicKeySpki } = await createAndStoreSigningKey();
      await api.post('/auth/signing-keys', { publicKeySpki, label: labelText.trim() || undefined }, { stepUp: 'Register a digital signing key' });
      setLabelText('');
      list.reload();
      await refresh();
    });

  return (
    <Card title="Digital signing keys">
      <p className="text-sm text-zinc-400">Your ECDSA P-256 signing key lives only in this browser and lets you cryptographically sign wills and attestations.</p>
      <Loaded state={list}>
        {(rows) =>
          rows.length ? (
            <ul className="mt-3 space-y-2">
              {rows.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 p-3 text-sm">
                  <span>
                    <span className="text-zinc-200">{k.label}</span> <span className="text-xs text-zinc-500">({k.algorithm})</span>
                    <span className="mt-0.5 block text-xs text-zinc-500">
                      Fingerprint: <Hash value={k.fingerprint} /> · {k.lastUsedAt ? `last signed ${dateTime(k.lastUsedAt)}` : 'never used'}
                    </span>
                  </span>
                  <ConfirmButton
                    size="sm"
                    variant="ghost"
                    title="Revoke signing key"
                    message={`Revoke "${k.label}"? It will no longer be accepted for new digital signatures.`}
                    confirmLabel="Revoke"
                    onConfirm={async () => {
                      await api.del(`/auth/signing-keys/${k.id}`, { stepUp: 'Revoke a digital signing key' });
                      await deleteLocalSigningKey(k.fingerprint).catch(() => undefined);
                      list.reload();
                      await refresh();
                    }}
                  >
                    Revoke
                  </ConfirmButton>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-zinc-500">No digital signing keys registered.</p>
          )
        }
      </Loaded>
      {supported ? (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <Field label="Key label (optional)">{(id) => <Input id={id} value={labelText} maxLength={80} placeholder="e.g. Primary signing certificate" onChange={(e) => setLabelText(e.target.value)} />}</Field>
          <Button loading={act.pending} onClick={add}>
            Create signing key
          </Button>
        </div>
      ) : (
        <div className="mt-3">
          <Notice tone="info">WebCrypto digital signing requires a secure context (HTTPS or localhost).</Notice>
        </div>
      )}
      <ErrorNotice error={act.error} />
    </Card>
  );
}

// ───────────────────────── Connected sign-in providers ─────────────────────────

export function LinkedAccountsCard() {
  const { me, refresh } = useAuth();
  const [params] = useSearchParams();
  const providers = useAsync(() => api.get<{ id: string; name: string }[]>('/auth/oauth/providers'), []);
  const act = useAction();
  if (!providers.data?.length && !me?.linkedAccounts.length) return null;
  const linked = new Set(me?.linkedAccounts.map((l) => l.provider));
  return (
    <Card title="Connected sign-in providers">
      {params.get('linked') && <Notice tone="success">Provider connected. You can now sign in with it.</Notice>}
      <ul className="mt-2 space-y-2">
        {providers.data?.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-2 text-sm">
            <span>{p.name}</span>
            {linked.has(p.id) ? (
              <ConfirmButton size="sm" variant="ghost" title={`Disconnect ${p.name}`} message="You will no longer be able to sign in with this provider." confirmLabel="Disconnect" onConfirm={() => api.del(`/auth/oauth/${p.id}`, { stepUp: 'Disconnect a sign-in provider' }).then(refresh)}>
                Disconnect
              </ConfirmButton>
            ) : (
              <Button size="sm" variant="secondary" loading={act.pending} onClick={() => act.run(() => startOAuth(p.id, 'link'))}>
                Connect
              </Button>
            )}
          </li>
        ))}
      </ul>
      <ErrorNotice error={act.error} />
    </Card>
  );
}

// ───────────────────────── Phone verification ─────────────────────────

export function PhoneVerification() {
  const { me, refresh } = useAuth();
  const [sent, setSent] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const act = useAction();
  if (!me?.profile.phone) return <p className="text-xs text-zinc-500">Add a phone number in international format (e.g. +14155550100) to receive codes by SMS.</p>;
  if (me.profile.phoneVerified) return <StatusBadge status="VERIFIED" text="Phone verified" />;
  return (
    <div className="space-y-2 rounded-lg border border-zinc-800 p-3">
      <p className="text-xs text-zinc-400">Verify {me.profile.phone} to receive security codes by SMS.</p>
      {!sent ? (
        <Button size="sm" variant="secondary" type="button" loading={act.pending} onClick={() => act.run(async () => setSent((await api.post('/auth/phone/send-code')).phone))}>
          Text me a code
        </Button>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={`Code sent to ${sent}`}>{(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
          <Button size="sm" type="button" loading={act.pending} disabled={code.length !== 6} onClick={() => act.run(() => api.post('/auth/phone/verify', { code }).then(refresh))}>
            Verify
          </Button>
        </div>
      )}
      <ErrorNotice error={act.error} />
    </div>
  );
}

// ───────────────────────── Global search ─────────────────────────

interface Hit {
  type: 'ESTATE' | 'WILL' | 'VERSION' | 'DOCUMENT' | 'ASSET' | 'PARTICIPANT' | 'TASK';
  id: string;
  estateId: string;
  estateName: string;
  title: string;
  subtitle: string | null;
}

/** Where a result opens for the role the user holds in that estate. */
function pathFor(hit: Hit, roles: Role[]) {
  const testator = roles.includes('TESTATOR');
  switch (hit.type) {
    case 'VERSION':
      return testator ? `/testator/will/versions/${hit.id}` : roles.includes('ADVOCATE') ? `/advocate/review/${hit.id}` : roles.includes('WITNESS') ? `/witness/attest/${hit.id}` : homeFor((roles[0] as Role) ?? null);
    case 'WILL':
      return testator ? '/testator/will/versions' : homeFor((roles[0] as Role) ?? null);
    case 'ASSET':
      return testator ? `/testator/assets/${hit.id}` : homeFor((roles[0] as Role) ?? null);
    case 'DOCUMENT':
      return testator ? '/testator/documents' : roles.includes('EXECUTOR') ? '/executor/documents' : homeFor((roles[0] as Role) ?? null);
    case 'PARTICIPANT':
      return testator ? '/testator/participants' : homeFor((roles[0] as Role) ?? null);
    case 'TASK':
      return '/tasks';
    default:
      return homeFor((roles[0] as Role) ?? null);
  }
}

export function Search() {
  const { estates, selectEstate } = useAuth();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);
  const results = useAsync(() => (q.trim().length >= 2 ? api.get<{ items: Hit[] }>(`/search?q=${encodeURIComponent(q.trim())}`) : Promise.resolve({ items: [] as Hit[] })), [q]);
  return (
    <>
      <PageHeader title="Search" subtitle="Estates, wills, versions, documents, assets, participants and tasks you are authorised to see." />
      <form
        role="search"
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ q: text });
        }}
      >
        <label htmlFor="search-page-input" className="sr-only">
          Search
        </label>
        <Input id="search-page-input" type="search" value={text} minLength={2} onChange={(e) => setText(e.target.value)} placeholder="Search…" />
        <Button type="submit">Search</Button>
      </form>
      {q.trim().length < 2 ? (
        <p className="text-sm text-zinc-500">Type at least 2 characters.</p>
      ) : (
        <Loaded state={results}>
          {(r) =>
            r.items.length ? (
              <ul className="space-y-2">
                {r.items.map((h) => {
                  const roles = estates.find((e) => e.id === h.estateId)?.roles ?? [];
                  return (
                    <li key={`${h.type}:${h.id}`}>
                      <Link to={pathFor(h, roles)} onClick={() => selectEstate(h.estateId)} className="block rounded-lg border border-zinc-800 p-3 hover:border-emerald-700">
                        <span className="mr-2 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">{label(h.type)}</span>
                        <span className="text-zinc-100">{h.title}</span>
                        <span className="block text-xs text-zinc-500">
                          {h.estateName}
                          {h.subtitle ? ` · ${label(h.subtitle)}` : ''}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState title="No results" message={`Nothing you can access matches “${q}”.`} />
            )
          }
        </Loaded>
      )}
    </>
  );
}
