import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker } from 'react-router-dom';
import { CheckCircle2, Circle, Plus, Trash2, Upload } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { bytes, dateTime, label } from '../../lib/format';
import { Button, Card, ConfirmButton, Dialog, EmptyState, ErrorNotice, Field, Hash, Input, Loaded, Notice, PageHeader, Select, Spinner, StatusBadge, Textarea } from '../../ui';
import { WillDocument } from './WillDocument';

const STEPS = ['Overview', 'Testator details', 'Family & relationships', 'Beneficiaries', 'Executors', 'Assets', 'Distribution', 'Special instructions', 'Documents', 'Review', 'Verification', 'Finalization'];

interface Person {
  name: string;
  relationship?: string;
  userId?: string;
}
interface Content {
  testator?: { fullName?: string; dateOfBirth?: string; residence?: string };
  family?: Person[];
  beneficiaries?: Person[];
  executors?: Person[];
  distribution?: string;
  specialInstructions?: string;
}
interface Clause {
  clauseNo: number;
  title: string;
  content: string;
}

/**
 * The structured will builder. Drafts autosave (optimistic revision check);
 * finalization is a separate, explicit workflow at the last step and never
 * happens from a save button.
 */
export default function WillBuilder() {
  const { estate } = useAuth();
  const estateId = estate!.id;
  const willState = useAsync(() => api.get(`/estates/${estateId}/will`), [estateId]);
  const create = useAction();
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState('TESTATOR_LED');

  const will = willState.data?.will;
  const draft = willState.data?.versions?.find((v: any) => !v.immutable);
  const active = willState.data?.versions?.find((v: any) => v.status === 'ACTIVE');

  if (willState.data && !will) {
    return (
      <>
        <PageHeader title="Start your will" subtitle="The structured will helps you prepare and verify your will. The signed legal document remains the authoritative artifact." />
        <Card>
          <form
            className="max-w-lg space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await create.run(() => api.post('/wills', { estateId, title, mode }))) willState.reload();
            }}
          >
            <Field label="Title" required>
              {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Last Will and Testament of …" />}
            </Field>
            <Field label="Who prepares the will?" hint="Advocate-led and collaborative wills allow your advocate to edit drafts.">
              {(id) => (
                <Select id={id} value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="TESTATOR_LED">I prepare it; my advocate reviews</option>
                  <option value="ADVOCATE_LED">My advocate prepares it with me</option>
                  <option value="COLLABORATIVE">We prepare it together</option>
                </Select>
              )}
            </Field>
            <ErrorNotice error={create.error} />
            <Button type="submit" loading={create.pending} disabled={!title.trim()}>
              Create will
            </Button>
          </form>
        </Card>
      </>
    );
  }

  return (
    <Loaded state={willState}>
      {() =>
        draft ? (
          <Builder key={draft.id} versionId={draft.id} estateId={estateId} onChanged={willState.reload} />
        ) : (
          <>
            <PageHeader title={will.title} subtitle="Your active will is finalized and immutable." />
            <Card>
              {active && (
                <p className="mb-4 text-sm text-zinc-300">
                  Version {active.versionNo} is active <Hash value={active.sha256} label="SHA-256" />
                </p>
              )}
              <p className="mb-4 text-sm text-zinc-400">Finalized versions are never edited. To change your will, create a new version: it starts as a copy of the current one, and the current version stays preserved until the new one is finalized.</p>
              <ErrorNotice error={create.error} />
              <Button loading={create.pending} onClick={() => create.run(() => api.post(`/wills/${will.id}/versions`, { changeSummary: 'New version' })).then((v) => v && willState.reload())}>
                Create new version
              </Button>
            </Card>
          </>
        )
      }
    </Loaded>
  );
}

function Builder({ versionId, estateId, onChanged }: { versionId: string; estateId: string; onChanged: () => void }) {
  const version = useAsync(() => api.get(`/versions/${versionId}`), [versionId]);
  const [step, setStep] = useState(0);
  const [content, setContent] = useState<Content>({});
  const [clauses, setClauses] = useState<Clause[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>();
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const revision = useRef<number>(0);
  const loaded = useRef(false);

  useEffect(() => {
    if (version.data && !loaded.current) {
      loaded.current = true;
      setContent(version.data.content ?? {});
      setClauses(version.data.clauses.map((c: any) => ({ clauseNo: c.clauseNo, title: c.title, content: c.content })));
      revision.current = version.data.revision;
      setLastSaved(version.data.updatedAt);
    }
  }, [version.data]);

  const v = version.data;
  const editable = !!v?.permissions.canEdit;
  const attested = v?.attestations?.some((a: any) => a.status === 'ACCEPTED' && a.coversCurrentContent);

  const save = useCallback(async () => {
    if (!editable) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      const res = await api.patch(`/versions/${versionId}`, { content, clauses: clauses.filter((c) => c.title.trim() && c.content.trim()).map((c, i) => ({ ...c, clauseNo: i + 1 })), expectedRevision: revision.current });
      revision.current = res.revision;
      setLastSaved(res.updatedAt);
      setDirty(false);
      if (res.status !== v?.status) {
        version.reload();
        onChanged();
      }
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  }, [content, clauses, editable, versionId, v?.status, version, onChanged]);

  // Autosave 1.5 s after the last edit.
  useEffect(() => {
    if (!dirty || !editable || (saveError instanceof ApiError && saveError.code === 'STALE_VERSION')) return;
    const t = setTimeout(() => void save(), 1500);
    return () => clearTimeout(t);
  }, [dirty, editable, save, saveError]);

  // Unsaved-change protection: in-app navigation and tab close.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const edit = <K extends keyof Content>(key: K, value: Content[K]) => {
    setContent((c) => ({ ...c, [key]: value }));
    setDirty(true);
  };

  if (!v) return <Loaded state={version}>{() => null}</Loaded>;

  return (
    <>
      <PageHeader
        title={v.will.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            Version {v.versionNo} <StatusBadge status={v.status} /> · {saving ? 'Saving…' : dirty ? 'Unsaved changes' : `Last saved ${dateTime(lastSaved)}`}
          </span>
        }
        actions={
          editable && (
            <Button variant="secondary" onClick={() => void save()} loading={saving} disabled={!dirty}>
              Save draft
            </Button>
          )
        }
      />
      {attested && editable && <Notice tone="warning">Attestations cover the exact content they were given for. Editing this draft now returns it to Draft and the advocate and witnesses will need to attest again.</Notice>}
      {!editable && v.status !== 'ACTIVE' && <Notice tone="info">This draft is read-only for you in the current will mode.</Notice>}
      {saveError ? <div className="mt-3"><ErrorNotice error={saveError} onRetry={saveError instanceof ApiError && saveError.code === 'STALE_VERSION' ? () => window.location.reload() : () => void save()} /></div> : null}

      <div className="mt-4 grid gap-6 lg:grid-cols-[220px_1fr]">
        <nav aria-label="Will builder steps">
          <ol className="flex gap-1 overflow-x-auto lg:flex-col">
            {STEPS.map((s, i) => (
              <li key={s}>
                <button onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined} className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm ${step === i ? 'bg-emerald-950/60 text-emerald-300' : 'text-zinc-400 hover:bg-zinc-900'}`}>
                  <span className="font-mono text-[11px] text-zinc-500">{String(i + 1).padStart(2, '0')}</span>
                  {s}
                </button>
              </li>
            ))}
          </ol>
          <div className="mt-3 hidden h-1.5 overflow-hidden rounded bg-zinc-800 lg:block" role="progressbar" aria-valuenow={step + 1} aria-valuemin={1} aria-valuemax={STEPS.length} aria-label="Progress">
            <div className="h-full bg-emerald-500" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
          </div>
        </nav>

        <div className="min-w-0 space-y-4">
          {step === 0 && (
            <Card title="Overview">
              <p className="text-sm text-zinc-300">Work through each step; your draft saves automatically. When the content is complete, submit it for verification: your advocate reviews and your witnesses attest this exact version. You then attach the signed legal document and finalize.</p>
              <p className="mt-3 text-sm text-zinc-400">Mode: {label(v.will.mode)}. Finalizing freezes the version, assigns its SHA-256 and queues a blockchain proof. Later changes always create a new version.</p>
            </Card>
          )}
          {step === 1 && (
            <Card title="Testator details">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Full legal name" required>
                  {(id) => <Input id={id} disabled={!editable} value={content.testator?.fullName ?? ''} onChange={(e) => edit('testator', { ...content.testator, fullName: e.target.value })} />}
                </Field>
                <Field label="Date of birth">
                  {(id) => <Input id={id} type="date" disabled={!editable} value={content.testator?.dateOfBirth ?? ''} onChange={(e) => edit('testator', { ...content.testator, dateOfBirth: e.target.value })} />}
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Residence">
                    {(id) => <Textarea id={id} rows={2} disabled={!editable} value={content.testator?.residence ?? ''} onChange={(e) => edit('testator', { ...content.testator, residence: e.target.value })} />}
                  </Field>
                </div>
              </div>
            </Card>
          )}
          {step === 2 && <PeopleEditor title="Family & relationships" people={content.family ?? []} editable={editable} onChange={(p) => edit('family', p)} />}
          {step === 3 && <PeopleEditor title="Beneficiaries" people={content.beneficiaries ?? []} editable={editable} onChange={(p) => edit('beneficiaries', p)} estateId={estateId} role="BENEFICIARY" />}
          {step === 4 && <PeopleEditor title="Executors" people={content.executors ?? []} editable={editable} onChange={(p) => edit('executors', p)} estateId={estateId} role="EXECUTOR" />}
          {step === 5 && <AssetsStep estateId={estateId} />}
          {step === 6 && (
            <Card title="Distribution">
              <p className="mb-3 text-xs text-zinc-400">Per-asset shares are set as allocations on each asset (validated so they never exceed 100%). Describe the overall distribution and any residuary estate here.</p>
              <Textarea aria-label="Distribution" rows={6} disabled={!editable} value={content.distribution ?? ''} onChange={(e) => edit('distribution', e.target.value)} />
              <ClauseEditor clauses={clauses} editable={editable} onChange={(c) => (setClauses(c), setDirty(true))} />
            </Card>
          )}
          {step === 7 && (
            <Card title="Special instructions">
              <Textarea aria-label="Special instructions" rows={8} disabled={!editable} value={content.specialInstructions ?? ''} onChange={(e) => edit('specialInstructions', e.target.value)} />
            </Card>
          )}
          {step === 8 && <DocumentsStep version={v} onChanged={version.reload} />}
          {step === 9 && (
            <Card title="Review">
              <WillDocument version={{ ...v, content, clauses }} />
            </Card>
          )}
          {step === 10 && <VerificationStep version={v} dirty={dirty} onChanged={() => (version.reload(), onChanged())} />}
          {step === 11 && <FinalizeStep version={v} dirty={dirty} onFinalized={version.reload} onDone={onChanged} />}

          <div className="flex justify-between">
            <Button variant="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>
              Back
            </Button>
            {step < STEPS.length - 1 && <Button variant="secondary" onClick={() => setStep(step + 1)}>Next: {STEPS[step + 1]}</Button>}
          </div>
        </div>
      </div>

      <Dialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        title="You have unsaved changes."
        footer={
          <>
            <Button variant="ghost" onClick={() => blocker.reset?.()}>
              Stay
            </Button>
            <Button variant="secondary" onClick={() => blocker.proceed?.()}>
              Leave without saving
            </Button>
            <Button onClick={async () => (await save(), blocker.proceed?.())}>Save</Button>
          </>
        }
      >
        <p className="text-zinc-300">Your latest edits have not been saved yet.</p>
      </Dialog>
    </>
  );
}

function PeopleEditor({ title, people, editable, onChange, estateId, role }: { title: string; people: Person[]; editable: boolean; onChange: (p: Person[]) => void; estateId?: string; role?: string }) {
  const participants = useAsync(() => (estateId ? api.get(`/estates/${estateId}/participants`) : Promise.resolve(null)), [estateId]);
  const candidates = (participants.data?.participants ?? []).filter((p: any) => p.role === role && p.status === 'ACTIVE');
  const set = (i: number, patch: Partial<Person>) => onChange(people.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <Card title={title}>
      {role && (
        <p className="mb-3 text-xs text-zinc-400">
          Linking a {label(role)} to their DecentraWill account lets the platform route tasks and controlled release to them. Invite them on the <Link to="/testator/participants" className="text-emerald-400">Participants</Link> page.
        </p>
      )}
      {people.length === 0 && <p className="mb-3 text-sm text-zinc-500">None added.</p>}
      <ul className="space-y-3">
        {people.map((p, i) => (
          <li key={i} className="grid gap-2 rounded-lg border border-zinc-800 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <Input aria-label="Name" placeholder="Full name" disabled={!editable} value={p.name} onChange={(e) => set(i, { name: e.target.value })} />
            <Input aria-label="Relationship" placeholder="Relationship" disabled={!editable} value={p.relationship ?? ''} onChange={(e) => set(i, { relationship: e.target.value })} />
            {role ? (
              <Select aria-label="Linked account" disabled={!editable} value={p.userId ?? ''} onChange={(e) => set(i, { userId: e.target.value || undefined, name: p.name || candidates.find((c: any) => c.userId === e.target.value)?.fullName || '' })}>
                <option value="">Not linked</option>
                {candidates.map((c: any) => (
                  <option key={c.userId} value={c.userId}>
                    {c.fullName ?? c.email}
                  </option>
                ))}
              </Select>
            ) : (
              <span />
            )}
            <Button variant="ghost" size="sm" aria-label="Remove" disabled={!editable} onClick={() => onChange(people.filter((_, j) => j !== i))}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      {editable && (
        <Button className="mt-3" variant="secondary" size="sm" onClick={() => onChange([...people, { name: '' }])}>
          <Plus className="h-4 w-4" /> Add
        </Button>
      )}
    </Card>
  );
}

function ClauseEditor({ clauses, editable, onChange }: { clauses: Clause[]; editable: boolean; onChange: (c: Clause[]) => void }) {
  return (
    <div className="mt-6">
      <h3 className="mb-2 text-sm font-semibold text-zinc-100">Clauses</h3>
      <ol className="space-y-3">
        {clauses.map((c, i) => (
          <li key={i} className="space-y-2 rounded-lg border border-zinc-800 p-3">
            <div className="flex gap-2">
              <span className="pt-2 font-mono text-xs text-zinc-500">{i + 1}.</span>
              <Input aria-label={`Clause ${i + 1} title`} placeholder="Clause title" disabled={!editable} value={c.title} onChange={(e) => onChange(clauses.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              <Button variant="ghost" size="sm" aria-label="Remove clause" disabled={!editable} onClick={() => onChange(clauses.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            <Textarea aria-label={`Clause ${i + 1} text`} rows={3} disabled={!editable} value={c.content} onChange={(e) => onChange(clauses.map((x, j) => (j === i ? { ...x, content: e.target.value } : x)))} />
          </li>
        ))}
      </ol>
      {editable && (
        <Button className="mt-3" variant="secondary" size="sm" onClick={() => onChange([...clauses, { clauseNo: clauses.length + 1, title: '', content: '' }])}>
          <Plus className="h-4 w-4" /> Add clause
        </Button>
      )}
    </div>
  );
}

function AssetsStep({ estateId }: { estateId: string }) {
  const assets = useAsync(() => api.get(`/estates/${estateId}/assets`, { limit: 100 }), [estateId]);
  return (
    <Card title="Assets" actions={<Link to="/testator/assets" className="text-xs text-emerald-400">Manage assets</Link>}>
      <Loaded state={assets}>
        {(page: any) =>
          page.items.length === 0 ? (
            <EmptyState title="No assets registered" action={<Link to="/testator/assets" className="text-sm text-emerald-400">Add assets</Link>} />
          ) : (
            <ul className="space-y-2 text-sm">
              {page.items.map((a: any) => {
                const total = a.allocations.reduce((s: number, x: any) => s + (x.percentage ?? 0), 0);
                return (
                  <li key={a.id} className="flex flex-wrap justify-between gap-2 rounded-lg border border-zinc-800 p-3">
                    <span>
                      {a.label} <span className="text-xs text-zinc-500">({label(a.category)})</span>
                    </span>
                    <span className={total === 100 ? 'text-emerald-400' : 'text-amber-400'}>{total}% allocated</span>
                  </li>
                );
              })}
            </ul>
          )
        }
      </Loaded>
    </Card>
  );
}

function DocumentsStep({ version, onChanged }: { version: any; onChanged: () => void }) {
  const upload = useAction();
  const file = useRef<HTMLInputElement>(null);
  const scanning = version.documents.some((d: any) => d.status === 'SCANNING');
  useEffect(() => {
    if (!scanning) return;
    const t = setInterval(onChanged, 2500);
    return () => clearInterval(t);
  }, [scanning, onChanged]);
  return (
    <Card title="Legal document package">
      <p className="mb-3 text-sm text-zinc-400">Attach the signed legal will (PDF, DOCX or image). It is scanned for malware, hashed with SHA-256 and encrypted with its own key before storage.</p>
      {version.documents.length === 0 ? (
        <p className="mb-3 text-sm text-zinc-500">No document attached.</p>
      ) : (
        <ul className="mb-3 space-y-2">
          {version.documents.map((d: any) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 p-3 text-sm">
              <span>
                {d.originalName} <span className="text-xs text-zinc-500">{bytes(d.sizeBytes)}</span>
              </span>
              <span className="flex items-center gap-2">
                <Hash value={d.sha256} />
                <StatusBadge status={d.status} text={d.status === 'SCANNING' ? 'Security scan in progress' : undefined} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {version.permissions.canEdit && (
        <>
          <input
            ref={file}
            type="file"
            className="sr-only"
            accept=".pdf,.docx,.png,.jpg,.jpeg,.txt"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f && (await upload.run(() => api.upload(`/versions/${version.id}/documents`, f, { category: 'WILL_PACKAGE' })))) onChanged();
            }}
          />
          <Button variant="secondary" loading={upload.pending} onClick={() => file.current?.click()}>
            <Upload className="h-4 w-4" /> Upload document
          </Button>
        </>
      )}
      <div className="mt-3">
        <ErrorNotice error={upload.error} />
      </div>
    </Card>
  );
}

function Requirements({ versionId, refreshKey }: { versionId: string; refreshKey: unknown }) {
  const r = useAsync(() => api.get(`/versions/${versionId}/readiness`), [versionId, refreshKey]);
  return (
    <Loaded state={r}>
      {(data: any) => (
        <ul className="space-y-2">
          {data.requirements.map((q: any) => (
            <li key={q.key} className="flex items-start gap-2 text-sm">
              {q.satisfied ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-label="Done" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-label="Outstanding" />}
              <span>
                <span className="text-zinc-100">{q.label}</span>
                <span className="block text-xs text-zinc-500">{q.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Loaded>
  );
}

function VerificationStep({ version, dirty, onChanged }: { version: any; dirty: boolean; onChanged: () => void }) {
  const submit = useAction();
  return (
    <Card title="Verification" actions={<StatusBadge status={version.status} />}>
      {version.status === 'DRAFT' && (
        <div className="mb-4 space-y-3">
          <p className="text-sm text-zinc-300">Submitting sends this exact version, identified by its content hash, to your advocate for review and to your witnesses for attestation.</p>
          <p>
            <Hash value={version.contentHash} label="Content hash" />
          </p>
          <ErrorNotice error={submit.error} />
          <Button loading={submit.pending} disabled={dirty} onClick={() => submit.run(() => api.post(`/versions/${version.id}/submit`)).then((r) => r && onChanged())}>
            Submit for verification
          </Button>
          {dirty && <p className="text-xs text-amber-400">Save your changes first.</p>}
        </div>
      )}
      {version.reviewNotes?.length > 0 && (
        <Notice tone="warning">
          <p className="font-medium">Your advocate requested changes</p>
          {version.reviewNotes.map((n: any, i: number) => (
            <p key={i} className="mt-1 text-xs">
              “{n.note}” · {dateTime(n.at)}
            </p>
          ))}
        </Notice>
      )}
      <h3 className="mb-2 mt-4 text-sm font-semibold text-zinc-100">Attestations</h3>
      {version.attestations.length === 0 ? (
        <p className="mb-4 text-sm text-zinc-500">None yet.</p>
      ) : (
        <ul className="mb-4 space-y-2 text-sm">
          {version.attestations.map((a: any) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 p-2">
              <span>
                {a.user.fullName ?? 'Participant'} · {label(a.role)}
              </span>
              <span className="flex items-center gap-2">
                <StatusBadge status={a.status} />
                {!a.coversCurrentContent && a.status === 'ACCEPTED' && <StatusBadge status="SUPERSEDED" text="Covers an earlier edit" />}
              </span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="mb-2 text-sm font-semibold text-zinc-100">Finalization checklist</h3>
      <Requirements versionId={version.id} refreshKey={version.updatedAt + version.status} />
    </Card>
  );
}

function FinalizeStep({ version, dirty, onFinalized, onDone }: { version: any; dirty: boolean; onFinalized: () => void; onDone: () => void }) {
  const readiness = useAsync(() => api.get(`/versions/${version.id}/readiness`), [version.id, version.status]);
  const [statement, setStatement] = useState('I confirm that this is my will and I finalize this version.');
  const [ack, setAck] = useState(false);
  const fin = useAction();
  const [result, setResult] = useState<any>(null);

  if (result) return <FinalizedPanel result={result} onDone={onDone} />;
  const ready = readiness.data?.ready;
  return (
    <Card title="Finalization">
      <p className="mb-4 text-sm text-zinc-300">Finalization is permanent. The version is frozen, its SHA-256 is computed by the server, it becomes your active will, and a blockchain proof is queued. Any later change requires a new version.</p>
      <Requirements versionId={version.id} refreshKey={version.status} />
      {readiness.data && !ready && <Notice tone="warning">Finalization becomes available once every requirement above is met.</Notice>}
      {ready && (
        <div className="mt-4 space-y-3">
          <Field label="Confirmation statement" required>
            {(id) => <Textarea id={id} rows={2} value={statement} onChange={(e) => setStatement(e.target.value)} />}
          </Field>
          <label className="flex items-start gap-2 text-sm text-zinc-300">
            <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            I have reviewed this version, I acknowledge the estate policy, and I understand the finalized version cannot be edited or deleted.
          </label>
          <ErrorNotice error={fin.error} />
          <ConfirmButton
            disabled={!ack || !statement.trim() || dirty}
            title={`Finalize version ${version.versionNo}`}
            message="You will be asked to re-verify your identity. This cannot be undone."
            confirmLabel="Re-verify and finalize"
            onConfirm={async () => { setResult(await api.post(`/versions/${version.id}/finalize`, { confirmationStatement: statement, policyAcknowledged: true }, { idempotent: true, stepUp: 'Finalize your will version' })); onFinalized(); }}
          >
            Finalize will
          </ConfirmButton>
        </div>
      )}
    </Card>
  );
}

/** Finalization success with live, honest blockchain status. */
function FinalizedPanel({ result, onDone }: { result: any; onDone: () => void }) {
  const [proof, setProof] = useState<any>(null);
  const settled = proof && proof.status !== 'PENDING';
  useEffect(() => {
    let alive = true;
    const poll = () => api.get(`/versions/${result.versionId}/blockchain-proof`).then((p) => alive && setProof(p)).catch(() => undefined);
    void poll();
    const t = settled ? undefined : setInterval(poll, 3000);
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [result.versionId, settled]);
  const status = proof?.status ?? result.blockchainAnchorStatus;
  const text = useMemo(() => (status === 'PENDING' ? (proof?.txHash ? 'Submitted, awaiting confirmation' : 'Queued') : status === 'CONFIRMED' && proof?.simulated ? 'Confirmed (simulated, no chain connected)' : undefined), [status, proof]);

  return (
    <Card title="Will finalized">
      <div className="space-y-3 text-sm">
        <Notice tone="success">Version {result.versionNo} is finalized and is now your active will.</Notice>
        <p>
          <Hash value={result.sha256} label="SHA-256" />
        </p>
        <div className="flex items-center gap-2">
          Blockchain proof: <StatusBadge status={proof?.simulated && status === 'CONFIRMED' ? 'SIMULATED' : status} text={text} />
          {status === 'PENDING' && <Spinner label="Checking" />}
        </div>
        {proof?.txHash && (
          <p>
            <Hash value={proof.txHash} label="Transaction" /> {proof.explorerUrl && <a className="text-xs text-emerald-400" href={proof.explorerUrl} target="_blank" rel="noreferrer">View on explorer</a>}
          </p>
        )}
        <p className="text-xs text-zinc-500">
          Network: {proof?.network ?? '—'} · Finalized {dateTime(result.finalizedAt)} · Reference {result.correlationId}
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          <Link to={`/testator/will/versions/${result.versionId}`} className="rounded-lg border border-zinc-700 px-3 py-2 text-sm hover:bg-zinc-900">
            View will & proofs
          </Link>
          <Button variant="secondary" onClick={() => window.print()}>
            Print receipt
          </Button>
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    </Card>
  );
}
