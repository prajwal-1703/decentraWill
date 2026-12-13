import { ReactNode, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Activity, Bell, Briefcase, CheckSquare, ClipboardCheck, Coins, FileText, Gauge, Gavel, HeartPulse, KeyRound, LayoutDashboard, LogOut, Menu, PenLine, ScrollText, Server, Shield, ShieldAlert, Users, Vote, X, Scale, History, Settings, UserCircle, Mail, Inbox, Search as SearchIcon } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { Role } from '../lib/types';
import { RoleBadge, Select, StatusBadge } from './index';
import { label } from '../lib/format';

type NavItem = { to: string; label: string; icon: typeof Shield };
const NAV: Record<Role, NavItem[]> = {
  TESTATOR: [
    { to: '/testator', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/testator/will/builder', label: 'My Will', icon: PenLine },
    { to: '/testator/will/versions', label: 'Versions', icon: History },
    { to: '/testator/assets', label: 'Assets', icon: Coins },
    { to: '/testator/participants', label: 'Participants', icon: Users },
    { to: '/testator/documents', label: 'Documents', icon: FileText },
    { to: '/verification', label: 'Verification', icon: ClipboardCheck },
    { to: '/testator/proof-of-life', label: 'Proof of Life', icon: HeartPulse },
    { to: '/testator/rules', label: 'Rules', icon: Scale },
    { to: '/testator/access', label: 'Access', icon: KeyRound },
    { to: '/testator/activity', label: 'Activity', icon: Activity },
  ],
  ADVOCATE: [
    { to: '/advocate', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/invitations', label: 'Requests', icon: Mail },
    { to: '/advocate/review', label: 'Will Review', icon: ScrollText },
    { to: '/advocate/verification', label: 'Activation Evidence', icon: ClipboardCheck },
    { to: '/advocate/transfers', label: 'Transfer Approvals', icon: Briefcase },
    { to: '/governance', label: 'Governance', icon: Vote },
    { to: '/tasks', label: 'Tasks', icon: CheckSquare },
    { to: '/advocate/activity', label: 'Activity', icon: Activity },
  ],
  WITNESS: [
    { to: '/witness', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/invitations', label: 'Invitations', icon: Mail },
    { to: '/verification', label: 'Identity', icon: ClipboardCheck },
    { to: '/witness/receipts', label: 'Receipts', icon: ScrollText },
  ],
  EXECUTOR: [
    { to: '/executor', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/executor/activation', label: 'Activation', icon: Gavel },
    { to: '/governance', label: 'Governance', icon: Vote },
    { to: '/tasks', label: 'Tasks', icon: CheckSquare },
    { to: '/executor/transfers', label: 'Transfers', icon: Briefcase },
    { to: '/executor/documents', label: 'Evidence', icon: FileText },
  ],
  BENEFICIARY: [
    { to: '/beneficiary', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/beneficiary/assets', label: 'Released Assets', icon: Coins },
    { to: '/governance', label: 'Votes', icon: Vote },
  ],
  ADMIN: [
    { to: '/admin', label: 'Dashboard', icon: Gauge },
    { to: '/admin/security', label: 'Security', icon: ShieldAlert },
    { to: '/admin/jobs', label: 'Jobs', icon: Server },
    { to: '/admin/reconciliation', label: 'Reconciliation', icon: Coins },
    { to: '/admin/users', label: 'Users', icon: Users },
    { to: '/admin/audit', label: 'Audit', icon: Activity },
    { to: '/admin/support', label: 'Exceptional Access', icon: KeyRound },
  ],
};

export const homeFor = (role: Role | null) => (role ? `/${role.toLowerCase()}` : '/select-estate');

export function Shell() {
  const { me, estates, estate, role, roles, selectEstate, selectRole, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    const poll = () => api.get('/notifications', { limit: 1 }).then((r) => alive && setUnread(r.unreadCount)).catch(() => undefined);
    void poll();
    const t = setInterval(poll, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [location.pathname]);

  const nav = role ? NAV[role] : [];
  const kycVerified = me?.kyc.status === 'VERIFIED';

  return (
    <div className="flex min-h-screen bg-[#0B0D11] text-zinc-100">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-emerald-600 focus:px-3 focus:py-1">
        Skip to content
      </a>
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 transform border-r border-[#1C212B] bg-[#0F1115] transition-transform motion-reduce:transition-none lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`} aria-label="Main navigation">
        <div className="flex h-16 items-center justify-between border-b border-[#1C212B] px-4">
          <Link to={homeFor(role)} className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-900/40 font-serif text-sm text-white">DW</span>
            <span className="font-serif text-lg text-white">DecentraWill</span>
          </Link>
          <button className="rounded p-1 text-zinc-400 lg:hidden" onClick={() => setOpen(false)} aria-label="Close navigation">
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav className="space-y-0.5 p-3" onClick={() => setOpen(false)}>
          {nav.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to.split('/').length <= 2} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${isActive ? 'bg-emerald-950/60 text-emerald-300' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'}`}>
              <item.icon className="h-4 w-4" aria-hidden />
              {item.label}
            </NavLink>
          ))}
          <div className="my-3 border-t border-[#1C212B]" />
          {[
            { to: '/invitations', label: 'Invitations', icon: Mail },
            { to: '/notifications', label: 'Notifications', icon: Inbox },
            { to: '/profile', label: 'Profile & Identity', icon: UserCircle },
            { to: '/settings', label: 'Security Settings', icon: Settings },
            { to: '/select-estate', label: 'All Estates', icon: Shield },
          ].map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-zinc-900 text-white' : 'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200'}`}>
              <item.icon className="h-4 w-4" aria-hidden />
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setOpen(false)} aria-hidden />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-[#1C212B] bg-[#0B0D11]/95 px-4 backdrop-blur">
          <button className="rounded p-1.5 text-zinc-300 lg:hidden" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu className="h-5 w-5" />
          </button>
          {estates.length > 0 && (
            <div className="min-w-0 max-w-[16rem] flex-1 sm:flex-none">
              <label className="sr-only" htmlFor="estate-select">
                Estate
              </label>
              <Select id="estate-select" value={estate?.id ?? ''} onChange={(e) => (selectEstate(e.target.value), navigate('/'))} className="py-1.5 text-xs">
                {estates.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {roles.length > 1 && (
            <div>
              <label className="sr-only" htmlFor="role-select">
                Acting as
              </label>
              <Select id="role-select" value={role ?? ''} onChange={(e) => (selectRole(e.target.value as Role), navigate(homeFor(e.target.value as Role)))} className="py-1.5 text-xs">
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {label(r)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {roles.length === 1 && role && <RoleBadge role={role} />}
          <form
            role="search"
            className="ml-auto hidden md:block"
            onSubmit={(e) => {
              e.preventDefault();
              const q = new FormData(e.currentTarget).get('q');
              if (typeof q === 'string' && q.trim().length >= 2) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
            }}
          >
            <label htmlFor="global-search" className="sr-only">
              Search
            </label>
            <input id="global-search" name="q" type="search" placeholder="Search…" minLength={2} className="w-44 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-600 focus:outline-none lg:w-56" />
          </form>
          <div className="ml-auto flex items-center gap-2 md:ml-0">
            <Link to="/search" className="rounded-lg p-2 text-zinc-300 hover:bg-zinc-900 md:hidden" aria-label="Search">
              <SearchIcon className="h-5 w-5" />
            </Link>
            <Link to="/verification" className="hidden items-center gap-1.5 sm:flex" title="Identity verification status">
              <StatusBadge status={me?.kyc.status} text={kycVerified ? 'Identity verified' : `Identity: ${label(me?.kyc.status)}`} />
            </Link>
            <Link to="/notifications" className="relative rounded-lg p-2 text-zinc-300 hover:bg-zinc-900" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>
              <Bell className="h-5 w-5" />
              {unread > 0 && <span className="absolute right-1 top-1 min-w-[1rem] rounded-full bg-emerald-500 px-1 text-center text-[10px] font-bold text-black">{unread > 99 ? '99+' : unread}</span>}
            </Link>
            <span className="hidden max-w-[10rem] truncate text-xs text-zinc-400 md:inline">{me?.profile.fullName ?? me?.email}</span>
            <button onClick={() => void logout().then(() => navigate('/login'))} className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-white" aria-label="Sign out" title="Sign out">
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 lg:px-8">
          <Outlet />
        </main>
        <footer className="border-t border-[#1C212B] px-4 py-3 text-center text-[11px] text-zinc-600">
          DecentraWill supports the preservation, verification and coordination of your will. Legal validity remains subject to applicable law and required professional processes.
        </footer>
      </div>
    </div>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#0B0D11] px-4 py-10 text-zinc-100">
      <Link to="/" className="mb-8 flex items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-900/40 font-serif text-white">DW</span>
        <span className="font-serif text-xl text-white">DecentraWill</span>
      </Link>
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}
