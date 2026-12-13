import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, refreshSession, session } from './api';
import { EstateSummary, LoginResult, Me, Role } from './types';
import { getPasskey, passkeysSupported } from './webauthn';
import { Button, Dialog, ErrorNotice, Field, Input } from '../ui';

interface AuthState {
  status: 'loading' | 'authenticated' | 'anonymous';
  me: Me | null;
  estates: EstateSummary[];
  estate: EstateSummary | null;
  /** The role the user is acting in. Always one the backend says they hold in the current estate. */
  role: Role | null;
  roles: Role[];
  /** Resolves to an mfaToken when a second step is required, otherwise null (signed in). */
  login(email: string, password: string): Promise<string | null>;
  /** Finishes any first or second factor (password, MFA code, passkey, OAuth). */
  complete(res: LoginResult): Promise<string | null>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
  selectEstate(id: string): void;
  selectRole(role: Role): void;
  /** Prompts the user to re-verify and returns a short-lived step-up proof. */
  stepUp(reason: string): Promise<string>;
}

const Ctx = createContext<AuthState | null>(null);
const PREF_KEY = 'dw.prefs'; // non-sensitive UI preference (selected estate / role ids)

const readPrefs = (): { estateId?: string; role?: Role } => {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) ?? '{}');
  } catch {
    return {};
  }
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [estates, setEstates] = useState<EstateSummary[]>([]);
  const [prefs, setPrefs] = useState(readPrefs);
  const [stepUpReq, setStepUpReq] = useState<{ reason: string; resolve: (t: string) => void; reject: (e: Error) => void } | null>(null);

  const load = useCallback(async () => {
    const [profile, list] = await Promise.all([api.get<Me>('/auth/me'), api.get<EstateSummary[]>('/estates')]);
    setMe(profile);
    setEstates(list);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    session.onSignedOut(() => {
      setMe(null);
      setEstates([]);
      setStatus('anonymous');
    });
    session.setStepUpHandler((reason) => new Promise<string>((resolve, reject) => setStepUpReq({ reason, resolve, reject })));
    (async () => {
      if (session.hasRefreshToken() && (await refreshSession())) {
        try {
          await load();
          return;
        } catch {
          session.clear();
        }
      }
      setStatus('anonymous');
    })();
  }, [load]);

  const estate = estates.find((e) => e.id === prefs.estateId) ?? estates[0] ?? null;
  const roles: Role[] = useMemo(() => [...(estate?.roles ?? []), ...(me?.isPlatformAdmin ? (['ADMIN'] as Role[]) : [])], [estate, me]);
  const role = roles.includes(prefs.role as Role) ? (prefs.role as Role) : roles[0] ?? null;

  const savePrefs = (next: { estateId?: string; role?: Role }) => {
    setPrefs(next);
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const value: AuthState = {
    status,
    me,
    estates,
    estate,
    role,
    roles,
    async login(email, password) {
      return value.complete(await api.post<LoginResult>('/auth/login', { email, password }));
    },
    async complete(res) {
      if ('mfaRequired' in res) return res.mfaToken;
      session.set(res);
      await load();
      return null;
    },
    async logout() {
      try {
        await api.post('/auth/logout');
      } catch {
        /* the session is cleared locally either way */
      }
      session.clear();
      setMe(null);
      setEstates([]);
      setStatus('anonymous');
    },
    refresh: load,
    selectEstate(id) {
      const target = estates.find((e) => e.id === id);
      savePrefs({ estateId: id, role: target?.roles.includes(role as Role) ? (role as Role) : target?.roles[0] });
    },
    selectRole(r) {
      savePrefs({ ...prefs, estateId: estate?.id, role: r });
    },
    stepUp: (reason) => new Promise<string>((resolve, reject) => setStepUpReq({ reason, resolve, reject })),
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      {stepUpReq && (
        <StepUpDialog
          me={me}
          reason={stepUpReq.reason}
          onDone={(token) => {
            stepUpReq.resolve(token);
            setStepUpReq(null);
          }}
          onCancel={() => {
            stepUpReq.reject(new ApiError(403, 'AUTH_STEP_UP_CANCELLED', 'Re-verification was cancelled, so the action was not performed.'));
            setStepUpReq(null);
          }}
        />
      )}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

type Method = 'PASSWORD' | 'OTP' | 'SMS' | 'TOTP' | 'PASSKEY';
const METHOD_LABEL: Record<Method, string> = { PASSWORD: 'Password', OTP: 'Email code', SMS: 'SMS code', TOTP: 'Authenticator app', PASSKEY: 'Passkey' };

/** Re-verification for high-risk actions, offering every method this account has set up. */
function StepUpDialog({ me, reason, onDone, onCancel }: { me: Me | null; reason: string; onDone: (token: string) => void; onCancel: () => void }) {
  const methods: Method[] = [
    ...(me?.security.passkeys && passkeysSupported() ? (['PASSKEY'] as Method[]) : []),
    ...(me?.security.totpEnabled ? (['TOTP'] as Method[]) : []),
    'PASSWORD',
    'OTP',
    ...(me?.security.phoneVerified ? (['SMS'] as Method[]) : []),
  ];
  const [method, setMethod] = useState<Method>(methods[0]);
  const [proof, setProof] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [codeSent, setCodeSent] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), [method]);
  const isCode = method === 'OTP' || method === 'SMS' || method === 'TOTP';

  const finish = (res: { stepUpToken: string; expiresAt: string }) => {
    session.rememberStepUp(res.stepUpToken, res.expiresAt);
    onDone(res.stepUpToken);
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (method === 'PASSKEY') {
        const { options, flowToken } = await api.post('/auth/step-up/passkey-options');
        finish(await api.post('/auth/step-up', { method: 'PASSKEY', passkey: await getPasskey(options), flowToken }));
      } else {
        finish(await api.post('/auth/step-up', { method: method === 'SMS' ? 'OTP' : method, verificationProof: proof }));
      }
    } catch (err) {
      setError(err instanceof DOMException ? new ApiError(400, 'PASSKEY_CANCELLED', 'The passkey prompt was cancelled or timed out.') : err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onCancel}
      title="Confirm it's you"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button form="step-up-form" type="submit" loading={busy} disabled={method !== 'PASSKEY' && !proof}>
            {method === 'PASSKEY' ? 'Use passkey' : 'Verify'}
          </Button>
        </>
      }
    >
      <p className="text-zinc-300">This is a sensitive action. Re-verify your identity to continue. The verification is valid for a few minutes on this device only.</p>
      <p className="rounded-md bg-zinc-900 p-2 text-xs text-zinc-400">{reason}</p>
      <form
        id="step-up-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-3"
      >
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Verification method">
          {methods.map((m) => (
            <Button key={m} type="button" size="sm" variant={method === m ? 'secondary' : 'ghost'} aria-pressed={method === m} onClick={() => (setMethod(m), setProof(''), setCodeSent(false), setError(undefined))}>
              {METHOD_LABEL[m]}
            </Button>
          ))}
        </div>
        {(method === 'OTP' || method === 'SMS') && (
          <div className="space-y-1.5">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={async () => {
                try {
                  await api.post('/auth/step-up/otp', { channel: method === 'SMS' ? 'SMS' : 'EMAIL' });
                  setCodeSent(true);
                  input.current?.focus();
                } catch (err) {
                  setError(err);
                }
              }}
            >
              {codeSent ? 'Send a new code' : method === 'SMS' ? 'Text me a 6-digit code' : 'Email me a 6-digit code'}
            </Button>
            {codeSent && <p className="text-xs text-emerald-400">6-digit code sent. Check your {method === 'SMS' ? 'messages' : 'inbox'} and enter it below.</p>}
          </div>
        )}
        {method === 'PASSKEY' ? (
          <p className="text-sm text-zinc-400">Your browser will ask you to confirm with your device (fingerprint, face or PIN).</p>
        ) : (
          <Field label={isCode ? '6-digit code' : 'Password'} required>
            {(id) => <Input ref={input} id={id} type={isCode ? 'text' : 'password'} inputMode={isCode ? 'numeric' : undefined} autoComplete={isCode ? 'one-time-code' : 'current-password'} value={proof} onChange={(e) => setProof(e.target.value)} />}
          </Field>
        )}
        <ErrorNotice error={error} />
      </form>
    </Dialog>
  );
}
