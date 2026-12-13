import { ComponentProps, ReactNode, useEffect, useRef, useState, ButtonHTMLAttributes, useId } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Inbox, Loader2, X } from 'lucide-react';
import { describeError } from '../lib/api';
import { label as fmt, shortHash } from '../lib/format';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────── Status system ─────────────────────────
// One mapping for every backend state, so a status reads the same everywhere.
type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'gold';
const TONES: Record<Tone, string> = {
  neutral: 'bg-zinc-800/70 text-zinc-300 border-zinc-700',
  info: 'bg-sky-950/60 text-sky-300 border-sky-800/60',
  success: 'bg-emerald-950/60 text-emerald-300 border-emerald-800/60',
  warning: 'bg-amber-950/50 text-amber-300 border-amber-800/60',
  danger: 'bg-red-950/50 text-red-300 border-red-800/60',
  gold: 'bg-yellow-950/40 text-gold-400 border-yellow-800/50',
};
const STATUS_TONE: Record<string, Tone> = {
  DRAFT: 'neutral', PENDING: 'warning', VERIFICATION_PENDING: 'warning', READY_TO_FINALIZE: 'info', FINALIZED: 'success', ACTIVE: 'success',
  SUPERSEDED: 'neutral', ACTIVATION_PENDING: 'warning', VERIFICATION_WINDOW: 'warning', GRACE_PERIOD: 'warning', APPROVAL_PENDING: 'warning',
  CONTROLLED_RELEASE: 'gold', EXECUTION_COORDINATION: 'gold', CLOSED: 'neutral', ARCHIVED: 'neutral',
  UPLOADING: 'info', SCANNING: 'info', VERIFIED: 'success', QUARANTINED: 'danger', AVAILABLE: 'success',
  NOT_REQUESTED: 'neutral', CONFIRMED: 'success', FAILED: 'danger', RECONCILIATION_REQUIRED: 'danger',
  EXPIRED: 'neutral', REVOKED: 'danger', ACCEPTED: 'success', REJECTED: 'danger', NOT_STARTED: 'neutral',
  OPEN: 'info', PASSED: 'success', CANCELLED: 'neutral', EXECUTED: 'success',
  SUBMITTED: 'info', EVIDENCE_PENDING: 'warning', VERIFICATION: 'warning', CHALLENGED: 'danger', GRACE: 'warning', APPROVED: 'success', RELEASED: 'gold',
  AUTHORIZATION_PENDING: 'warning', READY: 'info', IN_PROGRESS: 'info', COMPLETED: 'success', BLOCKED: 'danger',
  DUE_SOON: 'warning', ACTION_REQUIRED: 'warning', REMINDER: 'warning', UNDER_VERIFICATION: 'danger', PAUSED: 'neutral',
  IN_SETTLEMENT: 'gold', SENT: 'success', CAST: 'success', SIMULATED: 'gold', HIGH: 'danger', CRITICAL: 'danger', MEDIUM: 'warning', LOW: 'neutral',
};
/** Display names where the raw enum would mislead (blockchain states must never look alike). */
const STATUS_TEXT: Record<string, string> = {
  PENDING: 'Pending', NOT_REQUESTED: 'Not started', CONFIRMED: 'Confirmed', RECONCILIATION_REQUIRED: 'Reconciliation required',
  ACTIVE: 'Active', SIMULATED: 'Simulated', GRACE: 'Grace period',
};

export function StatusBadge({ status, text, tone }: { status?: string | null; text?: string; tone?: Tone }) {
  const s = status ?? 'UNKNOWN';
  return <span className={cx('inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap', TONES[tone ?? STATUS_TONE[s] ?? 'neutral'])}>{text ?? STATUS_TEXT[s] ?? fmt(s)}</span>;
}

export const RoleBadge = ({ role }: { role: string }) => <StatusBadge status={role} text={fmt(role)} tone={role === 'ADMIN' ? 'danger' : role === 'TESTATOR' ? 'gold' : 'info'} />;

// ───────────────────────── Primitives ─────────────────────────

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-500/40',
  secondary: 'bg-zinc-900 text-zinc-100 hover:bg-zinc-800 border-zinc-700',
  danger: 'bg-red-700 text-white hover:bg-red-600 border-red-500/40',
  ghost: 'bg-transparent text-zinc-300 hover:bg-zinc-800/60 border-transparent',
};

export function Button({ variant = 'primary', loading, children, className, disabled, size = 'md', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: 'sm' | 'md' }) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx('inline-flex items-center justify-center gap-2 rounded-lg border font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-2 text-sm', VARIANTS[variant], className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('min-w-0 rounded-xl border border-[#232936] bg-[#15181F] p-4 sm:p-5', className)}>
      {(title || actions) && (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold text-zinc-100">{title}</h2>}
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · DecentraWill`;
  }, [title]);
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-serif text-2xl text-white sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-sm text-zinc-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Field({ label, hint, required, error, children }: { label: string; hint?: string; required?: boolean; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-zinc-300">
        {label} {required && <span className="text-red-400" aria-hidden>*</span>}
      </label>
      {children(id)}
      {hint && !error && <p className="text-[11px] text-zinc-500">{hint}</p>}
      {error && <p className="text-[11px] text-red-400" role="alert">{error}</p>}
    </div>
  );
}

const inputClass = 'w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60';
export const Input = (p: ComponentProps<'input'>) => <input {...p} className={cx(inputClass, p.className)} />;
export const Textarea = (p: ComponentProps<'textarea'>) => <textarea rows={4} {...p} className={cx(inputClass, p.className)} />;
export const Select = (p: ComponentProps<'select'>) => <select {...p} className={cx(inputClass, p.className)} />;

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-6 text-sm text-zinc-400" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}…
    </div>
  );
}

export const Skeleton = ({ rows = 3 }: { rows?: number }) => (
  <div className="space-y-3" aria-busy="true" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="h-14 animate-pulse rounded-lg bg-zinc-800/50 motion-reduce:animate-none" />
    ))}
  </div>
);

export function EmptyState({ title, message, action }: { title: string; message?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-zinc-800 px-6 py-10 text-center">
      <Inbox className="mb-3 h-8 w-8 text-zinc-600" aria-hidden />
      <p className="text-sm font-medium text-zinc-200">{title}</p>
      {message && <p className="mt-1 max-w-md text-xs text-zinc-500">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const { title, message, correlationId } = describeError(error);
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden />
      <div className="flex-1">
        <p className="font-medium text-red-200">{title}</p>
        <p className="text-red-300/90">{message}</p>
        {correlationId && <p className="mt-1 font-mono text-[11px] text-red-400/80">Reference: {correlationId}</p>}
      </div>
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'success'; children: ReactNode }) {
  const styles = { info: 'border-sky-900/70 bg-sky-950/30 text-sky-200', warning: 'border-amber-900/70 bg-amber-950/30 text-amber-200', success: 'border-emerald-900/70 bg-emerald-950/30 text-emerald-200' };
  return <div className={cx('rounded-lg border p-3 text-sm', styles[tone])}>{children}</div>;
}

/** Shows a hash shortened, with the full value on hover and a copy button. */
export function Hash({ value, label }: { value?: string | null; label?: string }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="text-zinc-500">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-300" title={value}>
      {label && <span className="font-sans text-zinc-500">{label}</span>}
      {shortHash(value, 10)}
      <button
        type="button"
        className="rounded p-0.5 text-zinc-500 hover:text-zinc-200 focus-visible:ring-2 focus-visible:ring-emerald-400"
        aria-label={`Copy ${label ?? 'hash'}`}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </span>
  );
}

/** Accessible modal on the native <dialog> element (focus trap, Esc to close). */
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby="dialog-title"
      className={cx('w-[calc(100%-2rem)] rounded-xl border border-[#232936] bg-[#15181F] p-0 text-zinc-100 backdrop:bg-black/70', wide ? 'max-w-2xl' : 'max-w-md')}
    >
      {open && (
        <div className="p-5">
          <div className="mb-4 flex items-start justify-between gap-4">
            <h2 id="dialog-title" className="text-base font-semibold">
              {title}
            </h2>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-4 text-sm">{children}</div>
          {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** Explicit confirmation for high-impact or destructive actions. */
export function ConfirmButton({ children, title, message, confirmLabel = 'Confirm', variant = 'primary', onConfirm, disabled, size, requireText }: { children: ReactNode; title: string; message: ReactNode; confirmLabel?: string; variant?: Variant; onConfirm: () => Promise<unknown> | unknown; disabled?: boolean; size?: 'sm' | 'md'; requireText?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [typed, setTyped] = useState('');
  return (
    <>
      <Button variant={variant} size={size} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && (setOpen(false), setError(undefined), setTyped(''))}
        title={title}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant={variant}
              loading={busy}
              disabled={!!requireText && typed !== requireText}
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  await onConfirm();
                  setOpen(false);
                  setTyped('');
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
        <div className="text-zinc-300">{message}</div>
        {requireText && (
          <Field label={`Type "${requireText}" to confirm`} required>
            {(id) => <Input id={id} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />}
          </Field>
        )}
        <ErrorNotice error={error} />
      </Dialog>
    </>
  );
}

export function Timeline({ items }: { items: { title: string; detail?: ReactNode; at?: string; state: 'done' | 'current' | 'todo' | 'failed' }[] }) {
  const dot = { done: 'bg-emerald-500', current: 'bg-amber-400 ring-4 ring-amber-400/20', todo: 'bg-zinc-700', failed: 'bg-red-500' };
  return (
    <ol className="relative space-y-4 border-l border-zinc-800 pl-5">
      {items.map((i, idx) => (
        <li key={idx} className="relative">
          <span className={cx('absolute -left-[26px] top-1 h-2.5 w-2.5 rounded-full', dot[i.state])} aria-hidden />
          <p className={cx('text-sm', i.state === 'todo' ? 'text-zinc-500' : 'text-zinc-100')}>
            {i.title} <span className="sr-only">({i.state})</span>
          </p>
          {i.detail && <div className="text-xs text-zinc-400">{i.detail}</div>}
          {i.at && <p className="text-[11px] text-zinc-500">{i.at}</p>}
        </li>
      ))}
    </ol>
  );
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-[11px] uppercase tracking-wide text-zinc-500">{k}</dt>
          <dd className="mt-0.5 break-words text-zinc-200">{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Responsive table: horizontal scroll inside its own container on small screens. */
export function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty?: ReactNode }) {
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>;
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead>
          <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wide text-zinc-500">
            {head.map((h) => (
              <th key={h} className="px-2 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-zinc-900 align-top last:border-0">
              {r.map((c, j) => (
                <td key={j} className="px-2 py-2.5 text-zinc-300">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border border-[#232936] bg-[#15181F] p-4">
      <p className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</p>
      <div className="mt-1 text-lg font-semibold text-zinc-100">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-zinc-500">{hint}</div>}
    </div>
  );
}

/** Wraps an async load: skeleton while loading, error with retry, then content. */
export function Loaded<T>({ state, children, rows }: { state: { data?: T; error?: unknown; loading: boolean; reload: () => void }; children: (data: T) => ReactNode; rows?: number }) {
  if (state.error && state.data === undefined) return <ErrorNotice error={state.error} onRetry={state.reload} />;
  if (state.data === undefined) return <Skeleton rows={rows} />;
  return <>{children(state.data)}</>;
}
