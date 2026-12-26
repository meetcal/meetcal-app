import { isRecord } from '@/lib/is-record';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64Url(input: string): string | null {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of base64) {
    const index = BASE64_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  try {
    return decodeURIComponent(bytes.map((b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
  } catch {
    return null;
  }
}

export function tokenBelongsTo(token: string, userId: string): boolean {
  const payload = token.split('.')[1];
  if (!payload) return false;
  const json = decodeBase64Url(payload);
  if (!json) return false;
  try {
    const claims: unknown = JSON.parse(json);
    return isRecord(claims) && claims.sub === userId;
  } catch {
    return false;
  }
}

export function describeTokenClaims(
  token: string,
  nowMs: number = Date.now(),
): { iss: unknown; azp: unknown; aud: unknown; expiresInSeconds: number | null } | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  const json = decodeBase64Url(payload);
  if (!json) return null;
  try {
    const claims: unknown = JSON.parse(json);
    if (!isRecord(claims)) return null;
    return {
      iss: claims.iss,
      azp: claims.azp,
      aud: claims.aud,
      expiresInSeconds:
        typeof claims.exp === 'number' ? Math.round(claims.exp - nowMs / 1000) : null,
    };
  } catch {
    return null;
  }
}
