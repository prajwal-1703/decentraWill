/**
 * The single HTTP boundary to the DecentraWill API.
 *
 * - The access token lives in memory only. The rotating refresh token is kept
 *   in sessionStorage (this tab only, cleared when it closes) so a reload does
 *   not log the user out. Nothing else sensitive is stored in the browser.
 * - A 401 triggers one refresh attempt (single-flight), then the request is
 *   retried once. A failed refresh signs the user out.
 * - A step-up requirement (AUTH_STEP_UP_REQUIRED / _EXPIRED) asks the
 *   registered step-up handler for a proof and retries once with it.
 */
const BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '') + '/api/v1';
const REFRESH_KEY = 'dw.refresh';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, any> = {},
    readonly correlationId?: string,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut: () => void = () => undefined;
let stepUpHandler: ((reason: string) => Promise<string>) | null = null;
let cachedStepUp: { token: string; expiresAt: number } | null = null;

export const session = {
  set(tokens: { accessToken: string; refreshToken: string }) {
    accessToken = tokens.accessToken;
    try {
      sessionStorage.setItem(REFRESH_KEY, tokens.refreshToken);
    } catch {
      /* storage unavailable: the session lasts until reload */
    }
  },
  clear() {
    accessToken = null;
    cachedStepUp = null;
    try {
      sessionStorage.removeItem(REFRESH_KEY);
    } catch {
      /* ignore */
    }
  },
  hasRefreshToken: () => {
    try {
      return !!sessionStorage.getItem(REFRESH_KEY);
    } catch {
      return false;
    }
  },
  onSignedOut(fn: () => void) {
    onSignedOut = fn;
  },
  setStepUpHandler(fn: (reason: string) => Promise<string>) {
    stepUpHandler = fn;
  },
  rememberStepUp(token: string, expiresAt: string) {
    // Reuse a proof for its lifetime minus a safety margin.
    cachedStepUp = { token, expiresAt: new Date(expiresAt).getTime() - 30_000 };
  },
};

export async function refreshSession(): Promise<boolean> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let token: string | null = null;
    try {
      token = sessionStorage.getItem(REFRESH_KEY);
    } catch {
      /* ignore */
    }
    if (!token) return false;
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: token }) });
      if (!res.ok) throw new Error('refresh failed');
      session.set(await res.json());
      return true;
    } catch {
      session.clear();
      return false;
    }
  })();
  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Adds an Idempotency-Key (one key per logical action, reused on retry). */
  idempotent?: boolean;
  /** Ask for step-up up front (the API would demand it anyway). */
  stepUp?: string;
  /** Return the raw Response (downloads). */
  raw?: boolean;
}

function newKey() {
  return crypto.randomUUID();
}

async function parseError(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));
  return new ApiError(res.status, body.code ?? 'ERROR', body.message ?? `Request failed (${res.status})`, body.details ?? {}, body.correlationId);
}

async function getStepUp(reason: string): Promise<string> {
  if (cachedStepUp && cachedStepUp.expiresAt > Date.now()) return cachedStepUp.token;
  if (!stepUpHandler) throw new ApiError(403, 'AUTH_STEP_UP_REQUIRED', 'Step-up authentication is required');
  return stepUpHandler(reason);
}

export async function request<T = any>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = new URL(BASE + path, window.location.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const idempotencyKey = opts.idempotent ? newKey() : undefined;
  let stepUpToken = opts.stepUp ? await getStepUp(opts.stepUp) : undefined;

  const send = () => {
    const headers: Record<string, string> = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    if (stepUpToken) headers['x-step-up-token'] = stepUpToken;
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    let body: BodyInit | undefined;
    if (opts.body instanceof FormData) body = opts.body;
    else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    return fetch(url, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers, body });
  };

  let res: Response;
  try {
    res = await send();
  } catch {
    throw new ApiError(0, 'NETWORK_UNAVAILABLE', 'The service could not be reached. Check your connection and try again.');
  }

  if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh') && !path.startsWith('/auth/step-up')) {
    if (await refreshSession()) res = await send();
    else {
      onSignedOut();
      throw await parseError(res);
    }
  }

  if (res.status === 403) {
    const err = await parseError(res.clone());
    if (err.code === 'AUTH_STEP_UP_REQUIRED' || err.code === 'AUTH_STEP_UP_EXPIRED') {
      cachedStepUp = null;
      stepUpToken = await getStepUp(err.message);
      res = await send();
    }
  }

  if (!res.ok) throw await parseError(res);
  if (opts.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  get: <T = any>(path: string, query?: RequestOptions['query']) => request<T>(path, { query }),
  post: <T = any>(path: string, body: unknown = {}, opts: Omit<RequestOptions, 'body' | 'method'> = {}) => request<T>(path, { ...opts, method: 'POST', body }),
  patch: <T = any>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body }),
  put: <T = any>(path: string, body: unknown, opts: Omit<RequestOptions, 'body' | 'method'> = {}) => request<T>(path, { ...opts, method: 'PUT', body }),
  del: <T = any>(path: string, opts: Omit<RequestOptions, 'method'> = {}) => request<T>(path, { ...opts, method: 'DELETE' }),
  upload: <T = any>(path: string, file: File, fields: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file);
    return request<T>(path, { method: 'POST', body: form });
  },
  /** Authorised download: streams through the API, never a storage URL. */
  async download(path: string, opts: { stepUp?: string; method?: string; body?: unknown } = {}) {
    const res = await request<Response>(path, { raw: true, stepUp: opts.stepUp, method: opts.method, body: opts.body });
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'document');
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    return { name, sha256: res.headers.get('X-Document-SHA256') };
  },
};

/** Human copy for error codes: what happened, what it means, what to do. */
export function describeError(err: unknown): { title: string; message: string; correlationId?: string } {
  if (!(err instanceof ApiError)) return { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' };
  const titles: Record<string, string> = {
    NETWORK_UNAVAILABLE: 'Network unavailable',
    AUTH_SESSION_REVOKED: 'Session expired',
    AUTH_TOKEN_EXPIRED: 'Session expired',
    ESTATE_ACCESS_DENIED: "You don't have permission to access this resource",
    ACCESS_DENIED: "You don't have permission to do this",
    RESOURCE_NOT_FOUND: 'Not found',
    WORKFLOW_INVALID_STATE: "This action isn't available in the current workflow state",
    POLICY_NOT_SATISFIED: 'Requirements not met',
    STALE_VERSION: 'This changed since you opened it',
    DOCUMENT_QUARANTINED: 'Document quarantined',
    DOCUMENT_INTEGRITY_FAILED: 'Integrity check failed',
    RATE_LIMITED: 'Too many requests',
    VALIDATION_FAILED: 'Please check the form',
    AUTH_STEP_UP_CANCELLED: 'Verification cancelled',
  };
  let message = err.message;
  if (err.code === 'VALIDATION_FAILED' && Array.isArray(err.details?.validationErrors)) message = err.details.validationErrors.join('; ');
  if (err.status >= 500) message = 'The server could not complete the request. Try again; if it persists, contact support with the reference below.';
  return { title: titles[err.code] ?? (err.status === 409 ? 'Conflict' : err.status >= 500 ? 'Server error' : 'Request failed'), message, correlationId: err.status >= 500 ? err.correlationId : undefined };
}
