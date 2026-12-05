export const HTTP_VALIDATOR_CACHE_LIMIT = 64;

export type ValidatorEntry = {
  etag: string;
  body: unknown;
  started?: number;
};

export class ValidatorCache {
  private readonly entries = new Map<string, ValidatorEntry>();

  constructor(private readonly limit: number = HTTP_VALIDATOR_CACHE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`ValidatorCache limit must be a positive integer, got ${limit}`);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): ValidatorEntry | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: ValidatorEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function usableEtag(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const tag = value.trim();
  return tag.length > 0 ? tag : null;
}
