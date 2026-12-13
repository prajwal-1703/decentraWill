import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useAsync } from '../../lib/hooks';
import { dateTime, label } from '../../lib/format';
import { createAndStoreSigningKey, digitalSigningSupported, getLocalSigningKey, signWithLocalKey } from '../../lib/signing';
import { Button, Card, ConfirmButton, ErrorNotice, Field, Hash, Input, KeyValue, Notice, StatusBadge, Textarea } from '../../ui';

interface SigningKeyRow {
  id: string;
  label: string;
  algorithm: string;
  fingerprint: string;
}

/**
 * The attestation act. It always names the specific estate, will, version and
 * content hash: an attestation never covers any other or future version.
 */
export function AttestPanel({ version, role, estateName, onDone }: { version: any; role: 'ADVOCATE' | 'WITNESS'; estateName?: string; onDone: () => void }) {
  const { me, refresh } = useAuth();
  const [declineReason, setDeclineReason] = useState('');
  const [signerName, setSignerName] = useState<string | null>(null);
  const [localReady, setLocalReady] = useState<Record<string, boolean>>({});
  const [verifyRes, setVerifyRes] = useState<any>(null);
  const keys = useAsync(() => api.get<SigningKeyRow[]>('/auth/signing-keys'), []);
  const decline = useAction();
  const signAct = useAction();
  const verifyAct = useAction();
  const effectiveSignerName = signerName ?? me?.profile.fullName ?? '';

  useEffect(() => {
    let active = true;
    const rows = keys.data ?? [];
    Promise.all(rows.map(async (k) => [k.id, !!(await getLocalSigningKey(k.fingerprint))] as const)).then((entries) => {
      if (active) setLocalReady(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [keys.data]);

  const activeKey = (keys.data ?? []).find((k) => localReady[k.id]);
  const mine = version.attestations.find((a: any) => a.user.id === me?.id && a.role === role);
  const open = ['VERIFICATION_PENDING', 'READY_TO_FINALIZE'].includes(version.status) && !version.immutable;
  const current = mine && mine.status === 'ACCEPTED' && mine.coversCurrentContent;
  const kycOk = me?.kyc.status === 'VERIFIED';
  const hasWallet = typeof window !== 'undefined' && !!window.ethereum && (me?.wallets.length ?? 0) > 0;

  return (
    <Card title={role === 'WITNESS' ? 'Witness attestation' : 'Advocate acknowledgement'}>
      <KeyValue items={[['Estate', estateName ?? '—'], ['Will', version.will.title], ['Version', `v${version.versionNo} · ${label(version.status)}`], ['Content hash (SHA-256)', <span key="h" className="break-all font-mono text-xs">{version.contentHash}</span>]]} />
      <p className="mt-4 text-xs text-zinc-400">You are attesting only to this version, identified by the hash above. If the draft changes, your attestation stops applying and you will be asked again. A digital signature records your act; legal formalities (such as signing the paper will in the testator's presence) still apply.</p>
      {mine && (
        <div className="mt-3 space-y-1 text-sm">
          <p>
            Your attestation: <StatusBadge status={mine.status} /> <span className="text-xs text-zinc-400">({label(mine.method)})</span>{' '}
            {mine.attestedAt && <span className="text-xs text-zinc-500">· {dateTime(mine.attestedAt)}</span>}
          </p>
          {mine.fingerprint && (
            <p className="text-xs text-zinc-400">
              Key fingerprint: <Hash value={mine.fingerprint} /> {mine.signerName && `· Signer: ${mine.signerName}`}
            </p>
          )}
          {mine.hasSignature && (
            <div className="pt-1">
              <Button size="sm" variant="secondary" loading={verifyAct.pending} onClick={() => verifyAct.run(() => api.get(`/attestations/${mine.id}/verify-signature`).then(setVerifyRes))}>
                Verify cryptographic signature
              </Button>
              {verifyRes && (
                <p className={`mt-1 text-xs ${verifyRes.verified ? 'text-emerald-400' : 'text-red-400'}`}>
                  {verifyRes.verified ? `Signature valid (${verifyRes.algorithm ?? 'ECDSA'}).` : 'Signature verification failed.'}
                </p>
              )}
              <ErrorNotice error={verifyAct.error} />
            </div>
          )}
          {mine.status === 'ACCEPTED' && !mine.coversCurrentContent && <span className="block text-xs text-amber-400">The draft changed after you attested; review it and attest again.</span>}
          {mine.status === 'PENDING' && mine.method === 'E_SIGN' && <span className="block text-xs text-zinc-400">Waiting for the external e-signature provider callback.</span>}
        </div>
      )}
      {!open && <div className="mt-3"><Notice tone="info">This version is {label(version.status)} and is not open for attestation.</Notice></div>}
      {open && !kycOk && <div className="mt-3"><Notice tone="warning">Complete identity verification first (Profile → Identity verification).</Notice></div>}
      {open && !current && (
        <div className="mt-4 space-y-4">
          {digitalSigningSupported() && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-zinc-200">Cryptographic Digital Signature (ECDSA P-256)</p>
                {activeKey ? <StatusBadge status="ACTIVE" text={`Key ${activeKey.fingerprint.slice(0, 8)}…`} /> : <StatusBadge status="NOT_STARTED" text="No browser key" />}
              </div>
              {activeKey ? (
                <>
                  <Field label="Typed legal signer name">
                    {(id) => <Input id={id} value={effectiveSignerName} maxLength={120} placeholder="Full legal name" onChange={(e) => setSignerName(e.target.value)} />}
                  </Field>
                  <ConfirmButton
                    disabled={!kycOk || !effectiveSignerName.trim()}
                    title="Sign digitally and confirm"
                    message={<>You are cryptographically signing version {version.versionNo} (hash <Hash value={version.contentHash} />) with your ECDSA P-256 key. You will confirm with OTP / step-up verification.</>}
                    confirmLabel="Confirm & sign digitally"
                    onConfirm={async () => {
                      const { message } = await api.get<{ message: string }>(`/versions/${version.id}/attestation-message`, { role });
                      const signature = await signWithLocalKey(activeKey.fingerprint, message);
                      await api.post(
                        `/versions/${version.id}/attestations`,
                        { role, contentHash: version.contentHash, confirmed: true, method: 'DIGITAL_SIGNATURE', signature, signingKeyId: activeKey.id, signerName: effectiveSignerName.trim() },
                        { stepUp: 'Digitally sign a will version' },
                      );
                      onDone();
                    }}
                  >
                    Sign digitally & confirm
                  </ConfirmButton>
                </>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-zinc-400">Generate a private ECDSA P-256 signing key in this browser (private key never leaves your device) to sign directly.</p>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!kycOk}
                    loading={signAct.pending}
                    onClick={() =>
                      signAct.run(async () => {
                        const { publicKeySpki } = await createAndStoreSigningKey();
                        await api.post('/auth/signing-keys', { publicKeySpki, label: 'Browser Signing Key' }, { stepUp: 'Register a digital signing key' });
                        keys.reload();
                        await refresh();
                      })
                    }
                  >
                    Generate & register signing key
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              disabled={!kycOk}
              variant="secondary"
              title={role === 'WITNESS' ? 'Attest this will version' : 'Acknowledge this will version'}
              message={<>You confirm you reviewed version {version.versionNo} of “{version.will.title}” with content hash <Hash value={version.contentHash} />. You will confirm via OTP / step-up verification.</>}
              confirmLabel="Verify & attest"
              onConfirm={() => api.post(`/versions/${version.id}/attestations`, { role, contentHash: version.contentHash, confirmed: true, method: 'STEP_UP' }, { stepUp: 'Attest a will version' }).then(onDone)}
            >
              {role === 'WITNESS' ? 'Confirm with OTP / Step-Up' : 'Approve with OTP / Step-Up'}
            </ConfirmButton>

            {hasWallet && (
              <Button
                variant="secondary"
                disabled={!kycOk}
                loading={signAct.pending}
                onClick={() =>
                  signAct.run(async () => {
                    const [address] = await window.ethereum!.request({ method: 'eth_requestAccounts' });
                    const { message } = await api.get<{ message: string }>(`/versions/${version.id}/attestation-message`, { role });
                    const signature = await window.ethereum!.request({ method: 'personal_sign', params: [message, address] });
                    await api.post(`/versions/${version.id}/attestations`, { role, contentHash: version.contentHash, confirmed: true, method: 'WALLET_SIGNATURE', signature });
                    onDone();
                  })
                }
              >
                Sign with Ethereum wallet
              </Button>
            )}

            {mine?.status !== 'PENDING' && (
              <Button
                variant="ghost"
                disabled={!kycOk}
                loading={signAct.pending}
                onClick={() =>
                  signAct
                    .run(() => api.post(`/versions/${version.id}/attestations`, { role, contentHash: version.contentHash, confirmed: true, method: 'E_SIGN' }))
                    .then((r) => {
                      if (r?.signingUrl) window.open(r.signingUrl, '_blank', 'noopener');
                      if (r) onDone();
                    })
                }
              >
                External e-sign provider
              </Button>
            )}
          </div>
          <ErrorNotice error={signAct.error} />

          <Field label="Decline with a reason">
            {(id) => <Textarea id={id} rows={2} value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} />}
          </Field>
          <Button variant="secondary" size="sm" disabled={!declineReason.trim()} loading={decline.pending} onClick={() => decline.run(() => api.post(`/versions/${version.id}/attestations`, { role, contentHash: version.contentHash, confirmed: false, rejectionReason: declineReason })).then((r) => r && onDone())}>
            Decline to attest
          </Button>
          <ErrorNotice error={decline.error} />
        </div>
      )}
    </Card>
  );
}
