const ORIGINAL_BY_COPY: ReadonlyMap<string, string> = new Map([['1404', '1161']]);

export const originalOfCopiedEvent = (storedEventId: string): string | undefined => ORIGINAL_BY_COPY.get(storedEventId);
