import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { LoginResult } from '../../lib/types';
import { getPasskey, passkeysSupported } from '../../lib/webauthn';
import { useAuth } from '../../lib/auth';
import { Button, Card, ErrorNotice, Field, Input, Notice, Select, Spinner } from '../../ui';
import { Centered } from '../../ui/Shell';

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const submit = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

const OAUTH_KEY = 'dw.oauth'; // pending provider flow for this tab (flowToken binds state + PKCE verifier)

/** Starts provider sign-in or account linking: keeps the flowToken in this tab, then leaves for the provider. */
export async function startOAuth(provider: string, mode: 'login' | 'link') {
  const res = await api.post<{ authorizationUrl: string; flowToken: string }>(`/auth/oauth/${provider}/${mode === 'link' ? 'link-start' : 'start'}`);
  sessionStorage.setItem(OAUTH_KEY, JSON.stringify({ provider, mode, flowToken: res.flowToken }));
  window.location.assign(res.authorizationUrl);
}

const passkeyError = (err: unknown) => (err instanceof DOMException ? new ApiError(400, 'PASSKEY_CANCELLED', 'The passkey prompt was cancelled or timed out.') : err);

export function Login() {
  const { login, complete } = useAuth();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const { busy, error, submit } = useSubmit();
  const providers = useAsync(() => api.get<{ id: string; name: string }[]>('/auth/oauth/providers'), []);
  useEffect(() => {
    document.title = 'Sign in · DecentraWill';
  }, []);
  const done = (token: string | null) => (token ? setMfaToken(token) : navigate(from, { replace: true }));

  if (mfaToken) return <MfaStep mfaToken={mfaToken} onDone={() => navigate(from, { replace: true })} onRestart={() => setMfaToken(null)} />;

  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Sign in</h1>
        <p className="mb-5 mt-1 text-sm text-zinc-400">Authentication proves you control this account.</p>
        <form className="space-y-4" onSubmit={submit(async () => done(await login(email, password)))}>
          <Field label="Email" required>
            {(id) => <Input id={id} type="email" autoComplete="email webauthn" value={email} onChange={(e) => setEmail(e.target.value)} required />}
          </Field>
          <Field label="Password" required>
            {(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
          <ErrorNotice error={error} />
          <Button type="submit" loading={busy} className="w-full">
            Sign in
          </Button>
        </form>
        {(passkeysSupported() || (providers.data?.length ?? 0) > 0) && (
          <div className="mt-4 space-y-2 border-t border-zinc-800 pt-4">
            {passkeysSupported() && (
              <Button
                variant="secondary"
                className="w-full"
                disabled={busy}
                onClick={submit(async () => {
                  const { options, flowToken } = await api.post('/auth/passkeys/login-options');
                  const response = await getPasskey(options).catch((err) => Promise.reject(passkeyError(err)));
                  done(await complete(await api.post<LoginResult>('/auth/passkeys/login', { response, flowToken })));
                })}
              >
                Sign in with a passkey
              </Button>
            )}
            {providers.data?.map((p) => (
              <Button key={p.id} variant="secondary" className="w-full" disabled={busy} onClick={submit(() => startOAuth(p.id, 'login'))}>
                Continue with {p.name}
              </Button>
            ))}
          </div>
        )}
        <div className="mt-4 flex justify-between text-xs text-zinc-400">
          <Link to="/forgot-password" className="hover:text-white">
            Forgot password?
          </Link>
          <Link to="/register" className="hover:text-white">
            Create an account
          </Link>
        </div>
      </Card>
    </Centered>
  );
}

/** Second sign-in step: authenticator-app code or a recovery code. */
function MfaStep({ mfaToken, onDone, onRestart }: { mfaToken: string; onDone: () => void; onRestart: () => void }) {
  const { complete } = useAuth();
  const [method, setMethod] = useState<'TOTP' | 'RECOVERY_CODE'>('TOTP');
  const [code, setCode] = useState('');
  const { busy, error, submit } = useSubmit();
  const expired = error instanceof ApiError && error.code === 'AUTH_TOKEN_INVALID';
  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Two-step sign-in</h1>
        <p className="mb-5 mt-1 text-sm text-zinc-400">{method === 'TOTP' ? 'Enter the 6-digit code from your authenticator app.' : 'Enter one of your single-use recovery codes (xxxxx-xxxxx).'}</p>
        <form className="space-y-4" onSubmit={submit(async () => (await complete(await api.post<LoginResult>('/auth/login/mfa', { mfaToken, method, code: code.trim() })), onDone()))}>
          <Field label={method === 'TOTP' ? 'Authentication code' : 'Recovery code'} required>
            {(id) => <Input id={id} autoFocus inputMode={method === 'TOTP' ? 'numeric' : 'text'} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required maxLength={11} />}
          </Field>
          <ErrorNotice error={error} />
          {expired ? (
            <Button type="button" className="w-full" onClick={onRestart}>
              Start again
            </Button>
          ) : (
            <Button type="submit" loading={busy} className="w-full">
              Verify
            </Button>
          )}
        </form>
        <button type="button" className="mt-4 text-xs text-zinc-400 hover:text-white" onClick={() => (setMethod(method === 'TOTP' ? 'RECOVERY_CODE' : 'TOTP'), setCode(''))}>
          {method === 'TOTP' ? 'Lost your device? Use a recovery code' : 'Use the authenticator app instead'}
        </button>
      </Card>
    </Centered>
  );
}

/** Return leg of provider sign-in / linking (registered redirect URI: /auth/oauth/callback). */
export function OAuthCallback() {
  const { complete, status } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<unknown>();
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current || status === 'loading') return;
    started.current = true;
    const pending = (() => {
      try {
        return JSON.parse(sessionStorage.getItem(OAUTH_KEY) ?? 'null');
      } catch {
        return null;
      }
    })();
    sessionStorage.removeItem(OAUTH_KEY);
    const code = params.get('code');
    const state = params.get('state');
    if (!pending || !code || !state) {
      setError(new ApiError(400, 'AUTH_TOKEN_INVALID', params.get('error_description') ?? 'This sign-in link is not valid in this browser tab. Start again from the sign-in page.'));
      return;
    }
    (async () => {
      try {
        const body = { code, state, flowToken: pending.flowToken };
        if (pending.mode === 'link') {
          await api.post(`/auth/oauth/${pending.provider}/link`, body);
          navigate('/settings?linked=' + encodeURIComponent(pending.provider), { replace: true });
        } else {
          const token = await complete(await api.post<LoginResult>(`/auth/oauth/${pending.provider}/callback`, body));
          if (token) setMfaToken(token);
          else navigate('/', { replace: true });
        }
      } catch (err) {
        setError(err);
      }
    })();
  }, [params, complete, navigate, status]);

  if (mfaToken) return <MfaStep mfaToken={mfaToken} onDone={() => navigate('/', { replace: true })} onRestart={() => navigate('/login', { replace: true })} />;
  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Signing you in…</h1>
        {error ? (
          <div className="mt-4 space-y-3">
            <ErrorNotice error={error} />
            <Link to="/login" className="text-sm text-emerald-400 hover:underline">
              Back to sign in
            </Link>
          </div>
        ) : (
          <div className="mt-4 flex justify-center">
            <Spinner />
          </div>
        )}
      </Card>
    </Centered>
  );
}

export function Register() {
  const [form, setForm] = useState({ fullName: '', email: '', password: '', confirm: '', intendedRole: 'TESTATOR' });
  const [step, setStep] = useState<'form' | 'otp' | 'verified'>('form');
  const [otp, setOtp] = useState('');
  const [resent, setResent] = useState(false);
  const { busy, error, submit } = useSubmit();
  const mismatch = form.confirm.length > 0 && form.confirm !== form.password;
  const weak = form.password.length > 0 && !(form.password.length >= 10 && /[A-Za-z]/.test(form.password) && /\d/.test(form.password));
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  if (step === 'verified') {
    return (
      <Centered>
        <Card>
          <h1 className="font-serif text-2xl text-white">Account activated</h1>
          <div className="mt-3">
            <Notice tone="success">Your email ({form.email}) is verified and your account is active.</Notice>
          </div>
          <Link to="/login" className="mt-4 inline-block text-sm text-emerald-400 hover:underline">
            Sign in to continue
          </Link>
        </Card>
      </Centered>
    );
  }

  if (step === 'otp') {
    return (
      <Centered>
        <Card>
          <h1 className="font-serif text-2xl text-white">Check your email</h1>
          <p className="mt-1 text-sm text-zinc-400">We sent a verification link and 6-digit code to {form.email}. Click the link in your email or enter the 6-digit code below to activate your account.</p>
          <form
            className="mt-4 space-y-4"
            onSubmit={submit(async () => {
              await api.post('/auth/verify-email', { email: form.email, code: otp.trim() });
              setStep('verified');
            })}
          >
            <Field label="6-digit OTP" required>
              {(id) => <Input id={id} autoFocus inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} required maxLength={6} />}
            </Field>
            <ErrorNotice error={error} />
            {resent && <Notice tone="info">A fresh verification link and 6-digit code have been sent to {form.email}.</Notice>}
            <Button type="submit" loading={busy} disabled={otp.trim().length !== 6} className="w-full">
              Verify & activate account
            </Button>
          </form>
          <div className="mt-4 flex items-center justify-between text-xs text-zinc-400">
            <button
              type="button"
              className="hover:text-white"
              disabled={busy}
              onClick={() => void api.post('/auth/resend-verification', { email: form.email }).then(() => setResent(true))}
            >
              Resend email
            </button>
            <Link to="/login" className="hover:text-white">
              Go to sign in
            </Link>
          </div>
        </Card>
      </Centered>
    );
  }
  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Create your account</h1>
        <p className="mb-5 mt-1 text-sm text-zinc-400">Choose your primary role. One account can hold different roles across multiple estates.</p>
        <form className="space-y-4" onSubmit={submit(async () => (await api.post('/auth/register', { fullName: form.fullName, email: form.email, password: form.password, intendedRole: form.intendedRole }), setStep('otp')))}>
          <Field label="I am registering as" required>
            {(id) => (
              <Select id={id} value={form.intendedRole} onChange={set('intendedRole')}>
                <option value="TESTATOR">Testator — create & manage my will</option>
                <option value="ADVOCATE">Advocate — review wills & verify evidence</option>
                <option value="WITNESS">Witness — attest will versions</option>
                <option value="EXECUTOR">Executor — coordinate activation & asset transfers</option>
                <option value="BENEFICIARY">Beneficiary — receive released inheritance</option>
              </Select>
            )}
          </Field>
          <Field label="Full legal name" required>
            {(id) => <Input id={id} autoComplete="name" value={form.fullName} onChange={set('fullName')} required maxLength={120} />}
          </Field>
          <Field label="Email" required>
            {(id) => <Input id={id} type="email" autoComplete="email" value={form.email} onChange={set('email')} required />}
          </Field>
          <Field label="Password" required hint="At least 10 characters with a letter and a digit." error={weak ? 'Use at least 10 characters including a letter and a digit.' : undefined}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" value={form.password} onChange={set('password')} required />}
          </Field>
          <Field label="Confirm password" required error={mismatch ? 'Passwords do not match.' : undefined}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" value={form.confirm} onChange={set('confirm')} required />}
          </Field>
          <ErrorNotice error={error} />
          <Button type="submit" loading={busy} disabled={weak || mismatch || !form.confirm} className="w-full">
            Create account
          </Button>
        </form>
        <p className="mt-4 text-xs text-zinc-500">
          By creating an account you agree to the <Link to="/terms" className="underline">terms</Link> and <Link to="/privacy" className="underline">privacy notice</Link>.
        </p>
      </Card>
    </Centered>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<'working' | 'done' | 'otp'>(token ? 'working' : 'otp');
  const [error, setError] = useState<unknown>();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) return;
    // Remove the single-use secret from the address bar and history.
    window.history.replaceState(null, '', '/verify');
    api.post('/auth/verify-email', { token }).then(() => setState('done'), (err) => (setError(err), setState('otp')));
  }, [token]);

  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Email verification</h1>
        {state === 'working' && <Spinner label="Verifying" />}
        {state === 'done' && (
          <>
            <Notice tone="success">Your email address is verified and your account is active.</Notice>
            <Link to="/login" className="mt-4 inline-block text-sm text-emerald-400 hover:underline">
              Sign in
            </Link>
          </>
        )}
        {state === 'otp' && (
          <div className="mt-3 space-y-4">
            <p className="text-sm text-zinc-400">Enter your email and the 6-digit verification code sent to your inbox.</p>
            <form
              className="space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError(undefined);
                try {
                  await api.post('/auth/verify-email', { email, code: code.trim() });
                  setState('done');
                } catch (err) {
                  setError(err);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Field label="Email" required>
                {(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />}
              </Field>
              <Field label="6-digit OTP" required>
                {(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} required maxLength={6} />}
              </Field>
              <ErrorNotice error={error} />
              <Button type="submit" loading={busy} disabled={code.trim().length !== 6} className="w-full">
                Verify & activate
              </Button>
            </form>
            {resent ? (
              <Notice tone="info">If an unverified account exists for that address, a new 6-digit OTP is on its way.</Notice>
            ) : (
              <button
                type="button"
                className="text-xs text-zinc-400 hover:text-white disabled:opacity-50"
                disabled={!email.trim()}
                onClick={() => void api.post('/auth/resend-verification', { email }).finally(() => setResent(true))}
              >
                Send a new verification code
              </button>
            )}
          </div>
        )}
      </Card>
    </Centered>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, submit } = useSubmit();
  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Reset your password</h1>
        {sent ? (
          <Notice tone="info">If an account exists for {email}, a reset link has been sent. It expires in 30 minutes.</Notice>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={submit(async () => (await api.post('/auth/forgot-password', { email }), setSent(true)))}>
            <Field label="Email" required>
              {(id) => <Input id={id} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />}
            </Field>
            <ErrorNotice error={error} />
            <Button type="submit" loading={busy}>
              Send reset link
            </Button>
          </form>
        )}
        <Link to="/login" className="mt-4 inline-block text-xs text-zinc-400 hover:text-white">
          Back to sign in
        </Link>
      </Card>
    </Centered>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const [token] = useState(params.get('token') ?? '');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, submit } = useSubmit();
  useEffect(() => {
    if (params.get('token')) window.history.replaceState(null, '', '/reset-password');
  }, [params]);
  return (
    <Centered>
      <Card>
        <h1 className="font-serif text-2xl text-white">Choose a new password</h1>
        {done ? (
          <>
            <Notice tone="success">Your password was changed and every session was signed out.</Notice>
            <Link to="/login" className="mt-4 inline-block text-sm text-emerald-400 hover:underline">
              Sign in
            </Link>
          </>
        ) : !token ? (
          <p className="mt-2 text-sm text-zinc-400">This page needs the link from your reset email. <Link to="/forgot-password" className="text-emerald-400">Request a new one</Link>.</p>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={submit(async () => (await api.post('/auth/reset-password', { token, password }), setDone(true)))}>
            <Field label="New password" required hint="At least 10 characters with a letter and a digit.">
              {(id) => <Input id={id} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} />}
            </Field>
            <ErrorNotice error={error} />
            <Button type="submit" loading={busy}>
              Set password
            </Button>
          </form>
        )}
      </Card>
    </Centered>
  );
}
