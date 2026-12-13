# Frontend

React 19 + TypeScript + Vite 8, React Router 7 (data router), Tailwind CSS 3,
lucide icons. No other runtime dependencies: server state is loaded with a
small `useAsync` hook, mutations with `useAction`.

## Structure (`frontend/src`)

```
lib/api.ts        the single HTTP boundary: tokens, refresh, step-up retry, idempotency keys, downloads, error copy
lib/auth.tsx      session, profile, estates, current estate & role, sign-in completion (MFA), step-up dialog
lib/webauthn.ts   passkeys through the browser's native WebAuthn JSON helpers (no library)
lib/hooks.ts      useAsync / useAction
ui/index.tsx      design system: StatusBadge (one status mapping), Button, Card, Field, Dialog, ConfirmButton, Timeline, Table, Hash, states
ui/Shell.tsx      authenticated shell: role-aware sidebar, estate & role switchers, global search, notifications, identity badge
pages/public      landing, sign-in (password, two-step code, passkey, provider buttons), OAuth callback, registration, email verification, password reset, about/terms/privacy
pages/shared      estates & onboarding, invitations, notifications, profile (KYC, wallets, phone verification), security settings (authenticator app + recovery codes, passkeys, connected providers, sessions), search, verification center, governance, tasks, attestation panel (step-up or e-signature)
pages/testator    dashboard, will builder, versions, version detail & proofs, assets, participants, documents, proof of life, rules, access, activity
pages/advocate    dashboard, review workspace, activation evidence verification, transfer approvals
pages/witness     dashboard, attestation, receipts
pages/executor    dashboard, activation workspace, transfers, evidence
pages/beneficiary dashboard (released resources, acknowledgement), released assets
pages/admin       overview, security events, jobs & outbox replay, reconciliation, users, estates, audit, exceptional access
App.tsx           routes and guards
```

## Security UX

- Access token in memory only; the rotating refresh token in `sessionStorage`
  (this tab only). Only non-sensitive UI preferences (selected estate/role id)
  use `localStorage`. Secrets in links (verification, reset, invitation) are
  removed from the address bar immediately.
- Route guards: authentication (`RequireAuth`), estate presence, and role —
  the role must be one the API reports for the current estate. The API
  enforces the same rules; guards only avoid offering unusable screens.
- Step-up: when the API answers `AUTH_STEP_UP_REQUIRED`, the client opens the
  re-verification dialog and retries once. It offers only the methods the
  account has: passkey, authenticator app, password, email code, SMS code
  (verified phone). Proofs are cached in memory for their lifetime.
- Sign-in: a password sign-in with an authenticator app shows a second step
  (code or recovery code). Passkey sign-in uses discoverable credentials.
  Provider sign-in keeps the flow token in `sessionStorage` (this tab) until
  `/auth/oauth/callback` redeems it; recovery codes are shown exactly once.
- High-impact and destructive actions use explicit confirmation dialogs
  (archive and exceptional access require typing a word).
- Blockchain states are never conflated: Queued / Submitted / Pending /
  Confirmed / Failed / Reconciliation required, and "simulated" is always shown.
- Neutral legal wording throughout; activation screens say "verification
  required", never "death confirmed".

## Will builder

Twelve steps (overview → finalization), autosave 1.5 s after the last edit
with optimistic revision checks, unsaved-change protection for in-app
navigation (Stay / Save / Leave) and tab close, a document-style preview, the
verification checklist from the API, and finalization as a separate flow:
checklist → statement + acknowledgement → confirmation → step-up → success
panel with SHA-256 and live proof status.

## Accessibility & responsiveness

Semantic landmarks, skip link, labelled inputs (`Field`), native `<dialog>`
(focus trap, Esc), visible focus rings, `aria-current`/`aria-pressed`,
reduced-motion support, print stylesheet for receipts. Mobile: collapsible
navigation drawer, wrapped toolbars, tables scroll inside their card; verified
at 375 px without horizontal page overflow.

## Commands

```bash
npm run dev       # :3000 (PORT=… to change), proxies /api to API_PROXY_TARGET (default :4000)
npm run build     # type-check + production build (portals are code-split)
npm run lint      # oxlint
```

`VITE_API_BASE_URL` sets the API origin when it is not served from the same origin.
In development the sign-in page offers the seeded demo accounts and the
profile page can complete the mock KYC check; both are absent from
production builds.
