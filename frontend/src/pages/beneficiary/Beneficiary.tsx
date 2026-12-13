import { Link } from 'react-router-dom';
import { Download } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label, money } from '../../lib/format';
import { Button, Card, ConfirmButton, EmptyState, ErrorNotice, Hash, Loaded, Notice, PageHeader, StatusBadge, Table } from '../../ui';

export function BeneficiaryDashboard() {
  const { estate } = useAuth();
  const id = estate!.id;
  const grants = useAsync(() => api.get(`/estates/${id}/access-grants`), [id]);
  const transfers = useAsync(() => api.get(`/estates/${id}/transfer-cases`, { limit: 100 }), [id]);
  const docs = useAsync(() => api.get(`/estates/${id}/documents`, { limit: 100 }), [id]);
  const cases = useAsync(() => api.get(`/estates/${id}/activation-cases`), [id]);
  const act = useAction();
  const live = (grants.data ?? []).filter((g: any) => g.status === 'ACTIVE');
  const will = live.find((g: any) => g.resourceType === 'WILL_VERSION');

  return (
    <>
      <PageHeader title="Beneficiary" subtitle={estate!.name} />
      <Loaded state={grants}>
        {() =>
          live.length === 0 ? (
            <Card>
              <Notice tone="info">Access is controlled by estate policy. Nothing has been released to you.</Notice>
              {(cases.data ?? []).length > 0 && <p className="mt-3 text-sm text-zinc-400">Estate stage: <StatusBadge status={cases.data![0].status} /></p>}
              <p className="mt-3 text-xs text-zinc-500">If the estate policy includes beneficiaries in governance, proposals awaiting your vote appear under <Link to="/governance" className="text-emerald-400">Votes</Link>.</p>
            </Card>
          ) : (
            <div className="space-y-4">
              <Notice tone="success">Resources were released to you until {dateTime(live[0].expiresAt)}. You see only what the will allocates to you.</Notice>
              {will && <Card title="Will"><Link to={`/beneficiary/will/${will.resourceId}`} className="text-sm text-emerald-400">Read the released will version</Link></Card>}
              <Card title="Released documents">
                <Loaded state={docs}>
                  {(page: any) => page.items.length === 0 ? <p className="text-sm text-zinc-500">No documents released.</p> : (
                    <Table head={['File', 'Integrity', '']} rows={page.items.map((d: any) => [d.fileName, <Hash key="h" value={d.sha256} />, <Button key="d" size="sm" variant="ghost" aria-label={`Download ${d.fileName}`} onClick={() => act.run(() => api.download(`/documents/${d.id}/download`))}><Download className="h-4 w-4" /></Button>])} />
                  )}
                </Loaded>
                <ErrorNotice error={act.error} />
              </Card>
              <Card title="Your transfers">
                <Loaded state={transfers}>
                  {(page: any) => page.items.length === 0 ? <p className="text-sm text-zinc-500">No transfer cases yet.</p> : (
                    <Table
                      head={['Asset', 'Type', 'Status', '']}
                      rows={page.items.map((t: any) => [
                        t.asset.label,
                        t.type === 'PHYSICAL_LEGAL' ? 'Legal transfer coordination' : 'Digital transfer',
                        <StatusBadge key="s" status={t.status} />,
                        t.status === 'COMPLETED' && !t.acknowledgedAt ? (
                          <ConfirmButton key="a" size="sm" title="Acknowledge receipt" message={`Confirm that you received ${t.asset.label}?`} confirmLabel="Acknowledge" onConfirm={() => api.post(`/transfer-cases/${t.id}/acknowledge`).then(transfers.reload)}>Acknowledge receipt</ConfirmButton>
                        ) : t.acknowledgedAt ? <span key="d" className="text-xs text-emerald-400">Acknowledged {dateTime(t.acknowledgedAt)}</span> : null,
                      ])}
                    />
                  )}
                </Loaded>
              </Card>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

export function BeneficiaryAssets() {
  const { estate } = useAuth();
  const assets = useAsync(() => api.get(`/estates/${estate!.id}/assets`, { limit: 100 }), [estate?.id]);
  return (
    <>
      <PageHeader title="Released assets" subtitle="Only assets the will allocates to you, and only your own share." />
      <Loaded state={assets}>
        {(page: any) =>
          page.items.length === 0 ? (
            <EmptyState title="Nothing released" message="Access is controlled by estate policy." />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {page.items.map((a: any) => (
                <Card key={a.id} title={a.label} actions={<StatusBadge status={a.status === 'REGISTERED' ? 'ACTIVE' : a.status} text={label(a.status)} />}>
                  <p className="text-xs text-zinc-500">{label(a.category)} · estimated {money(a.valuation, a.currency)}</p>
                  {a.allocations.map((x: any) => (
                    <p key={x.id} className="mt-2 text-sm text-zinc-200">
                      Your share: {x.percentage !== null ? `${x.percentage}%` : money(x.fixedAmount, a.currency)}
                      {x.instructions && <span className="block text-xs text-zinc-400">{x.instructions}</span>}
                    </p>
                  ))}
                  {a.transferCases.map((t: any) => <p key={t.id} className="mt-2 text-xs">Transfer: <StatusBadge status={t.status} /></p>)}
                </Card>
              ))}
            </div>
          )
        }
      </Loaded>
    </>
  );
}
