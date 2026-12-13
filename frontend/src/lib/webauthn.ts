/**
 * Passkeys through the browser's own WebAuthn JSON helpers
 * (PublicKeyCredential.parse*OptionsFromJSON + credential.toJSON()),
 * so no client library is needed. Older browsers simply don't offer passkeys.
 */
type PKC = typeof PublicKeyCredential & {
  parseCreationOptionsFromJSON?: (o: unknown) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (o: unknown) => PublicKeyCredentialRequestOptions;
};

export const passkeysSupported = () => {
  const P = (globalThis as { PublicKeyCredential?: PKC }).PublicKeyCredential;
  return !!P?.parseCreationOptionsFromJSON && !!P.parseRequestOptionsFromJSON && !!navigator.credentials;
};

const toJSON = (cred: Credential | null) => {
  if (!cred) throw new Error('No passkey was selected');
  return (cred as PublicKeyCredential & { toJSON(): unknown }).toJSON();
};

export async function createPasskey(options: unknown) {
  return toJSON(await navigator.credentials.create({ publicKey: (PublicKeyCredential as PKC).parseCreationOptionsFromJSON!(options) }));
}

export async function getPasskey(options: unknown) {
  return toJSON(await navigator.credentials.get({ publicKey: (PublicKeyCredential as PKC).parseRequestOptionsFromJSON!(options) }));
}
