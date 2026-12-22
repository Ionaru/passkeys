/** The part of CBOR that a WebAuthn attestation object and COSE key need. Lengths and integers fit in 16 bits. */

const textEncoder = new TextEncoder();

/** Joins byte arrays into one. */
export function concatenateBytes(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function encodeHead(majorType: number, value: number): Uint8Array<ArrayBuffer> {
  const prefix = majorType << 5;
  if (value < 24) {
    return Uint8Array.of(prefix | value);
  }
  if (value < 256) {
    return Uint8Array.of(prefix | 24, value);
  }
  return Uint8Array.of(prefix | 25, value >> 8, value & 0xff);
}

/** Encodes a positive or negative integer. */
export function encodeInteger(value: number): Uint8Array<ArrayBuffer> {
  return value >= 0 ? encodeHead(0, value) : encodeHead(1, -1 - value);
}

/** Encodes a byte string. */
export function encodeByteString(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return concatenateBytes(encodeHead(2, bytes.length), bytes);
}

/** Encodes a text string. */
export function encodeTextString(text: string): Uint8Array<ArrayBuffer> {
  const bytes = textEncoder.encode(text);
  return concatenateBytes(encodeHead(3, bytes.length), bytes);
}

/** Encodes a map from keys and values that are already encoded. */
export function encodeMap(
  entries: readonly (readonly [Uint8Array, Uint8Array])[],
): Uint8Array<ArrayBuffer> {
  return concatenateBytes(encodeHead(5, entries.length), ...entries.flat());
}
