import { Link, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAsync } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { EmptyState, Card, Hash, Loaded, Notice, PageHeader, StatusBadge, Table } from '../../ui';
import { WillDocument } from '../testator/WillDocument';
import { AttestPanel } from '../shared/Attest';
import { KycCard } from '../shared/Shared';

export function WitnessDashboard() {
  const { me } = useAuth();
  const desk = useAsync(() => api.get('/attestations/mine'), []);
  const pending = (desk.data?.pending ?? []).filter((p: any) => p.role === 'WITNESS');
  return (
    <>
      <PageHeader title="Witness dashboard" subtitle="You can view and attest only the specific will versions you are asked to witness." />
      {me?.kyc.status !== 'VERIFIED' && <div className="mb-4"><KycCard /></div>}
      <Card title="Wills awaiting your attestation">
        <Loaded state={desk}>
          {() => pending.length === 0 ? <EmptyState title="Nothing to attest" message="When a testator submits a will version for verification, it appears here." /> : (
            <Table head={['Estate', 'Will', 'Version', 'Content hash', '']} rows={pending.map((p: any) => [p.estateName, p.willTitle, `v${p.versionNo}`, <Hash key="h" value={p.contentHash} />, <Link key="l" to={`/witness/attest/${p.versionId}`} className="text-emerald-400">Review & attest</Link>])} />
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function WitnessAttest() {
  const { versionId } = useParams();
  const { estates } = useAuth();
  const version = useAsync(() => api.get(`/versions/${versionId}`), [versionId]);
  return (
    <Loaded state={version}>
      {(v: any) => (
        <>
          <PageHeader title="Attest will version" />
          <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
            <WillDocument version={v} />
            <AttestPanel version={v} role="WITNESS" estateName={estates.find((e) => e.id === v.estateId)?.name} onDone={version.reload} />
          </div>
        </>
      )}
    </Loaded>
  );
}

export function WitnessReceipts() {
  const desk = useAsync(() => api.get('/attestations/mine'), []);
  return (
    <>
      <PageHeader title="Attestation receipts" subtitle="A record of each version you attested and the exact content hash you attested to." />
      <Loaded state={desk}>
        {(d: any) => (
          <Card>
            <Table
              head={['Estate', 'Will', 'Version', 'Attested hash', 'Status', 'Date']}
              empty={<EmptyState title="No attestations yet" />}
              rows={d.receipts.map((r: any) => [r.estateName, r.willTitle, `v${r.versionNo}`, <Hash key="h" value={r.contentHash} />, <span key="s"><StatusBadge status={r.status} />{r.versionSha256 && <span className="block text-[11px] text-emerald-400">Version finalized</span>}</span>, dateTime(r.attestedAt)])}
            />
            <div className="mt-4"><Notice tone="info">Your attestation covers only the version and hash shown. It does not extend to later versions.</Notice></div>
          </Card>
        )}
      </Loaded>
    </>
  );
}
