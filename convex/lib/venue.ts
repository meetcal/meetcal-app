const STORED_FOR_UNKNOWN: ReadonlySet<string> = new Set(['tbd', 'unknown']);

export function knownVenuePart(part: string): string {
  const trimmed = part.trim();
  return STORED_FOR_UNKNOWN.has(trimmed.toLowerCase()) ? '' : trimmed;
}
