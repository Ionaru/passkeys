export function isWebAuthnAvailable(): boolean {
  return typeof globalThis.PublicKeyCredential === 'function';
}
