/** What `readJsonBody` found. `value` can be any JSON value. */
export type JsonBody =
  | { readonly outcome: 'json'; readonly value: unknown }
  | { readonly outcome: 'invalid' }
  | { readonly outcome: 'too-large' };

/**
 * Whether the request says it carries JSON. A browser only sends this media type to another site after asking that site
 * for permission, so a page elsewhere cannot use a visitor's browser to finish a ceremony. Browsers judge the part before
 * the first semicolon, so it must match exactly: `text/plain; application/json` counts as plain text.
 */
export function hasJsonMediaType(request: Request): boolean {
  const [mediaType = ''] = (request.headers.get('content-type') ?? '').split(';');
  return mediaType.trim().toLowerCase() === 'application/json';
}

/**
 * Reads the body and stops as soon as it is larger than `maximumBytes`, whatever `Content-Length` says. Throws when
 * something else on the server has read it, because the client did nothing wrong then.
 */
export async function readJsonBody(request: Request, maximumBytes: number): Promise<JsonBody> {
  if (request.bodyUsed || request.body?.locked) {
    throw new Error(
      'passkeys: the request body was already read. Mount the passkey routes before anything that reads it',
    );
  }
  if (Number(request.headers.get('content-length')) > maximumBytes) {
    return { outcome: 'too-large' };
  }
  const decoder = new TextDecoder();
  let text = '';
  let receivedBytes = 0;
  try {
    const reader = request.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
      // Reading a tiny part costs as much as a large one, so each counts for at least 64 bytes: at most 1024 parts.
      receivedBytes += Math.max(part.value.byteLength, 64);
      if (receivedBytes > maximumBytes) {
        // Not awaited: the answer does not depend on it.
        reader?.cancel().catch(() => undefined);
        return { outcome: 'too-large' };
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return { outcome: 'json', value: JSON.parse(text + decoder.decode()) };
  } catch {
    return { outcome: 'invalid' };
  }
}
