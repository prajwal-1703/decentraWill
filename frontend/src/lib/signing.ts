const DB_NAME = 'decentrawill.signing';
const STORE = 'keys';

export interface StoredSigningKey {
  fingerprint: string;
  privateKey: CryptoKey;
  publicKeySpki: string;
  createdAt: string;
}

export const digitalSigningSupported = () =>
  typeof window !== 'undefined' && !!window.crypto?.subtle && !!window.indexedDB;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'fingerprint' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i += 1) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createAndStoreSigningKey(): Promise<{ fingerprint: string; publicKeySpki: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const fingerprint = await sha256Hex(spki);
  const publicKeySpki = toBase64(spki);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ fingerprint, privateKey: pair.privateKey, publicKeySpki, createdAt: new Date().toISOString() } satisfies StoredSigningKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return { fingerprint, publicKeySpki };
}

export async function getLocalSigningKey(fingerprint: string): Promise<StoredSigningKey | null> {
  if (!digitalSigningSupported()) return null;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(fingerprint);
    req.onsuccess = () => resolve((req.result as StoredSigningKey | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function signWithLocalKey(fingerprint: string, message: string): Promise<string> {
  const record = await getLocalSigningKey(fingerprint);
  if (!record) throw new Error('The private signing key is not available in this browser');
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(message));
  return toBase64(sig);
}

export async function deleteLocalSigningKey(fingerprint: string): Promise<void> {
  if (!digitalSigningSupported()) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(fingerprint);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
