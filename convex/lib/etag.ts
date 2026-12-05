export type Revalidated = { etag: string; json?: string };

export function etagOf(text: string): string {
  return `"${cyrb53(text, 0x9e3779b9)}${cyrb53(text, 0x85ebca6b)}"`;
}

function cyrb53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, '0');
}

function stripWeak(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}

export function revalidated(body: unknown, ifNoneMatch: string | undefined): Revalidated {
  return revalidatedJson(JSON.stringify(body), ifNoneMatch);
}

export function revalidatedJson(json: string, ifNoneMatch: string | undefined): Revalidated {
  const etag = etagOf(json);
  if (ifNoneMatch && stripWeak(ifNoneMatch) === etag) return { etag };
  return { etag, json };
}

export async function revalidatedText(
  etag: string,
  json: () => Promise<string>,
  ifNoneMatch: string | undefined,
): Promise<Revalidated> {
  if (ifNoneMatch && stripWeak(ifNoneMatch) === etag) return { etag };
  return { etag, json: await json() };
}
