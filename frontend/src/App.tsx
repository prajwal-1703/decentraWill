import { lazy, ReactNode, Suspense, useEffect } from 'react';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation, useRouteError } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { Role } from './lib/types';
import { Shell, homeFor } from './ui/Shell';
import { EmptyState, Spinner } from './ui';
import Landing from './pages/public/Landing';
import { ForgotPassword, Login, OAuthCallback, Register, ResetPassword, VerifyEmail } from './pages/public/Auth';
import Legal from './pages/public/Legal';
import { Governance, Invitations, NotFound, Notifications, Profile, SelectEstate, Settings, Tasks, Verification } from './pages/shared/Shared';
import { Search } from './pages/shared/Security';

// Portals are split into their own chunks.
const T = {
  Dashboard: lazy(() => import('./pages/testator/Dashboard')),
  WillBuilder: lazy(() => import('./pages/testator/WillBuilder')),
};
const tp = <K extends keyof typeof import('./pages/testator/Pages')>(k: K) => lazy(() => import('./pages/testator/Pages').then((m) => ({ default: m[k] as any })));
const ap = <K extends keyof typeof import('./pages/advocate/Advocate')>(k: K) => lazy(() => import('./pages/advocate/Advocate').then((m) => ({ default: m[k] as any })));
const wp = <K extends keyof typeof import('./pages/witness/Witness')>(k: K) => lazy(() => import('./pages/witness/Witness').then((m) => ({ default: m[k] as any })));
const ep = <K extends keyof typeof import('./pages/executor/Executor')>(k: K) => lazy(() => import('./pages/executor/Executor').then((m) => ({ default: m[k] as any })));
const bp = <K extends keyof typeof import('./pages/beneficiary/Beneficiary')>(k: K) => lazy(() => import('./pages/beneficiary/Beneficiary').then((m) => ({ default: m[k] as any })));
const adm = <K extends keyof typeof import('./pages/admin/Admin')>(k: K) => lazy(() => import('./pages/admin/Admin').then((m) => ({ default: m[k] as any })));

const Versions = tp('Versions');
const VersionDetail = tp('VersionDetail');
const Assets = tp('Assets');
const AssetDetail = tp('AssetDetail');
const Participants = tp('Participants');
const Documents = lazy(() => import('./pages/testator/Pages').then((m) => ({ default: m.Documents })));
const ProofOfLife = tp('ProofOfLife');
const Rules = tp('Rules');
const Access = tp('Access');
const Activity = tp('Activity');
const AdvocateDashboard = ap('AdvocateDashboard');
const ReviewList = ap('ReviewList');
const ReviewWorkspace = ap('ReviewWorkspace');
const ActivationVerification = ap('ActivationVerification');
const TransferApprovals = ap('TransferApprovals');
const WitnessDashboard = wp('WitnessDashboard');
const WitnessAttest = wp('WitnessAttest');
const WitnessReceipts = wp('WitnessReceipts');
const ExecutorDashboard = ep('ExecutorDashboard');
const ActivationWorkspace = ep('ActivationWorkspace');
const Transfers = ep('Transfers');
const BeneficiaryDashboard = bp('BeneficiaryDashboard');
const BeneficiaryAssets = bp('BeneficiaryAssets');
const AdminDashboard = adm('AdminDashboard');
const AdminSecurity = adm('AdminSecurity');
const AdminJobs = adm('AdminJobs');
const AdminReconciliation = adm('AdminReconciliation');
const AdminUsers = adm('AdminUsers');
const AdminEstates = adm('AdminEstates');
const AdminAudit = adm('AdminAudit');
const AdminSupport = adm('AdminSupport');

/** Authentication guard: unauthenticated users go to /login and come back afterwards. */
function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Spinner label="Restoring your session" />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Shell />;
}

/**
 * Role guard: the role must be one the backend reports for the CURRENT estate
 * (or platform admin). The API enforces the same rules; this only keeps the UI
 * from offering screens the user cannot use.
 */
function RequireRole({ role, children }: { role: Role; children?: ReactNode }) {
  const { roles, estate, me, selectRole, role: acting } = useAuth();
  const holds = role === 'ADMIN' ? !!me?.isPlatformAdmin : roles.includes(role);
  useEffect(() => {
    if (holds && acting !== role) selectRole(role);
  }, [holds, acting, role, selectRole]);
  if (role === 'ADMIN') {
    return me?.isPlatformAdmin ? <>{children ?? <Outlet />}</> : <Forbidden what="platform administration" />;
  }
  if (!estate) return <Navigate to="/select-estate" replace />;
  if (!roles.includes(role)) return <Forbidden what={`the ${role.toLowerCase()} workspace of ${estate.name}`} />;
  return <>{children ?? <Outlet />}</>;
}

function RequireEstate() {
  const { estate } = useAuth();
  return estate ? <Outlet /> : <Navigate to="/select-estate" replace />;
}

function Forbidden({ what }: { what: string }) {
  return <EmptyState title="You don't have permission to access this" message={`Your account has no role that allows access to ${what}. Switch estate or role, or ask the testator for an invitation.`} />;
}

function Home() {
  const { status, role } = useAuth();
  if (status === 'loading') return <Spinner />;
  if (status === 'authenticated') return <Navigate to={homeFor(role)} replace />;
  return <Landing />;
}

function RouteError() {
  const error = useRouteError() as Error;
  const chunk = /dynamically imported module|Failed to fetch/.test(error?.message ?? '');
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0B0D11] p-6">
      <EmptyState title={chunk ? 'A new version is available' : 'Something went wrong'} message={chunk ? 'Reload the page to continue.' : 'An unexpected error occurred while showing this page.'} action={<button className="rounded-lg bg-emerald-600 px-3 py-2 text-sm text-white" onClick={() => window.location.reload()}>Reload</button>} />
    </div>
  );
}

const S = (el: ReactNode) => <Suspense fallback={<Spinner />}>{el}</Suspense>;

const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    element: (
      <AuthProvider>
        <Outlet />
      </AuthProvider>
    ),
    children: [
      { path: '/', element: <Home /> },
      { path: '/about', element: <Legal page="about" /> },
      { path: '/terms', element: <Legal page="terms" /> },
      { path: '/privacy', element: <Legal page="privacy" /> },
      { path: '/how-it-works', element: <Navigate to="/#how-it-works" replace /> },
      { path: '/security', element: <Navigate to="/#security" replace /> },
      { path: '/login', element: <Login /> },
      { path: '/auth/oauth/callback', element: <OAuthCallback /> },
      { path: '/register', element: <Register /> },
      { path: '/verify', element: <VerifyEmail /> },
      { path: '/forgot-password', element: <ForgotPassword /> },
      { path: '/reset-password', element: <ResetPassword /> },
      {
        element: <RequireAuth />,
        children: [
          { path: '/select-estate', element: <SelectEstate /> },
          { path: '/select-role', element: <Navigate to="/select-estate" replace /> },
          { path: '/invitations', element: <Invitations /> },
          { path: '/notifications', element: <Notifications /> },
          { path: '/profile', element: <Profile /> },
          { path: '/settings', element: <Settings /> },
          { path: '/search', element: <Search /> },
          { path: '/verification', element: <Verification /> },
          {
            element: <RequireEstate />,
            children: [
              { path: '/governance', element: <Governance /> },
              { path: '/tasks', element: <Tasks /> },
            ],
          },
          {
            path: '/testator',
            element: <RequireRole role="TESTATOR" />,
            children: [
              { index: true, element: S(<T.Dashboard />) },
              { path: 'dashboard', element: <Navigate to="/testator" replace /> },
              { path: 'will', element: <Navigate to="/testator/will/builder" replace /> },
              { path: 'will/builder', element: S(<T.WillBuilder />) },
              { path: 'will/versions', element: S(<Versions />) },
              { path: 'will/versions/:versionId', element: S(<VersionDetail />) },
              { path: 'assets', element: S(<Assets />) },
              { path: 'assets/:assetId', element: S(<AssetDetail />) },
              { path: 'participants', element: S(<Participants />) },
              { path: 'documents', element: S(<Documents />) },
              { path: 'verification', element: <Navigate to="/verification" replace /> },
              { path: 'proof-of-life', element: S(<ProofOfLife />) },
              { path: 'rules', element: S(<Rules />) },
              { path: 'access', element: S(<Access />) },
              { path: 'activity', element: S(<Activity />) },
            ],
          },
          {
            path: '/advocate',
            element: <RequireRole role="ADVOCATE" />,
            children: [
              { index: true, element: S(<AdvocateDashboard />) },
              { path: 'requests', element: <Navigate to="/invitations" replace /> },
              { path: 'estates', element: <Navigate to="/select-estate" replace /> },
              { path: 'review', element: S(<ReviewList />) },
              { path: 'review/:versionId', element: S(<ReviewWorkspace />) },
              { path: 'evidence', element: S(<Documents categories={['OTHER', 'IDENTITY', 'ASSET_EVIDENCE']} title="Evidence" />) },
              { path: 'attestations', element: S(<ReviewList />) },
              { path: 'verification', element: S(<ActivationVerification />) },
              { path: 'transfers', element: S(<TransferApprovals />) },
              { path: 'activity', element: S(<Activity />) },
            ],
          },
          {
            path: '/witness',
            element: <RequireRole role="WITNESS" />,
            children: [
              { index: true, element: S(<WitnessDashboard />) },
              { path: 'invitations', element: <Navigate to="/invitations" replace /> },
              { path: 'verification', element: <Navigate to="/verification" replace /> },
              { path: 'wills', element: <Navigate to="/witness" replace /> },
              { path: 'attest/:versionId', element: S(<WitnessAttest />) },
              { path: 'receipts', element: S(<WitnessReceipts />) },
              { path: 'receipt', element: <Navigate to="/witness/receipts" replace /> },
            ],
          },
          {
            path: '/executor',
            element: <RequireRole role="EXECUTOR" />,
            children: [
              { index: true, element: S(<ExecutorDashboard />) },
              { path: 'activation', element: S(<ActivationWorkspace />) },
              { path: 'execution', element: <Navigate to="/executor/activation" replace /> },
              { path: 'transfers', element: S(<Transfers />) },
              { path: 'documents', element: S(<Documents categories={['ACTIVATION_EVIDENCE', 'TRANSFER_EVIDENCE']} title="Evidence" />) },
              { path: 'evidence', element: <Navigate to="/executor/documents" replace /> },
              { path: 'tasks', element: <Navigate to="/tasks" replace /> },
              { path: 'governance', element: <Navigate to="/governance" replace /> },
            ],
          },
          {
            path: '/beneficiary',
            element: <RequireRole role="BENEFICIARY" />,
            children: [
              { index: true, element: S(<BeneficiaryDashboard />) },
              { path: 'assets', element: S(<BeneficiaryAssets />) },
              { path: 'documents', element: <Navigate to="/beneficiary" replace /> },
              { path: 'will/:versionId', element: S(<VersionDetail />) },
              { path: 'votes', element: <Navigate to="/governance" replace /> },
            ],
          },
          {
            path: '/admin',
            element: <RequireRole role="ADMIN" />,
            children: [
              { index: true, element: S(<AdminDashboard />) },
              { path: 'dashboard', element: <Navigate to="/admin" replace /> },
              { path: 'health', element: <Navigate to="/admin" replace /> },
              { path: 'security', element: S(<AdminSecurity />) },
              { path: 'jobs', element: S(<AdminJobs />) },
              { path: 'reconciliation', element: S(<AdminReconciliation />) },
              { path: 'users', element: S(<AdminUsers />) },
              { path: 'estates', element: S(<AdminEstates />) },
              { path: 'audit', element: S(<AdminAudit />) },
              { path: 'support', element: S(<AdminSupport />) },
            ],
          },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
