import { HISTORY_READY, summaryOf } from '../convex/lib/history';
import { MAX_FALLBACK_NAMES, MAX_SCANNED_NAMES } from '../convex/lib/nameSearch';
import { INDEX_RANGES_ONE_QUERY_MAY_READ } from '../convex/lib/readBudget';
import type { ApiLiftingResult } from '../convex/lib/results';
import { RESULT_NAMES_VIEW } from '../convex/lib/viewKeys';
import { textChunks, writeView } from '../convex/lib/views';
import type { WrappedAnswer } from '../convex/lib/wrapped';
import { search, wrapped, WRAPPED_FALLBACK_NAMES } from '../convex/results';
import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from './support/fakeDb';

answerPremiumReadsWithoutAPass();

type Lifter = [name: string, federation: string];
type Search = { matched_name: string | null; suggestions: string[]; results: ApiLiftingResult[]; truncated: boolean };

const numbered = (prefix: string, count: number, federation: string): Lifter[] =>
  Array.from({ length: count }, (_, i) => [`${prefix}${String(i).padStart(4, '0')} Quillfeather`, federation]);

const resultOf = ([name, federation]: Lifter): ApiLiftingResult => ({
  id: 1,
  event_id: '1',
  federation,
  meet: 'Test Open',
  date: '2026-03-01',
  name,
  age: 'Open Men',
  body_weight: 80,
  snatch1: 100,
  snatch2: 0,
  snatch3: 0,
  snatch_best: 100,
  cj1: 120,
  cj2: 0,
  cj3: 0,
  cj_best: 120,
  total: 220,
  adaptive: false,
});

async function searching(lifters: Lifter[]) {
  const fake = fakeMutationCtx({ data_versions: [{ table: HISTORY_READY, version: 1 }] });
  await writeView(fake.ctx as never, RESULT_NAMES_VIEW, textChunks(lifters.map(([name]) => name).join('\n')), [], { text: true });
  const documents = new Map(
    lifters.map((lifter) => {
      const rows = [resultOf(lifter)];
      return [lifter[0].toLowerCase(), { athlete_history: { json: JSON.stringify(rows) }, athlete_summary: summaryOf(rows) }];
    }),
  );
  const ranges = { count: 0 };
  const query = (table: string) => {
    ranges.count += 1;
    if (table !== 'athlete_history' && table !== 'athlete_summary') return fake.ctx.db.query(table);
    return {
      withIndex: (_index: string, build: (q: { eq: (field: string, value: string) => string }) => string) => {
        const key = build({ eq: (_field, value) => value });
        return { unique: async () => documents.get(key)?.[table] ?? null };
      },
    };
  };
  const ctx = { ...fake.ctx, db: { ...fake.ctx.db, query } };
  return {
    ranges,
    suggest: async (includeFederations?: string[]) => await handlerOf<Record<string, unknown>, Search>(search)(ctx, { query: 'quillfeather', ...(includeFederations ? { includeFederations } : {}) }),
    dated: async (includeFederations?: string[]) =>
      await handlerOf<Record<string, unknown>, Search>(search)(ctx, { query: 'quillfeather', startDate: '2026-01-01', endDate: '2026-12-31', ...(includeFederations ? { includeFederations } : {}) }),
    wrapped: async () => await handlerOf<Record<string, unknown>, WrappedAnswer>(wrapped)(ctx, { query: 'quillfeather', year: 2026 }),
  };
}

const ZOE: Lifter = ['Zoe Quillfeather', 'USAW'];
const BOTH_HIDDEN = ['BWL', 'WCH'];

describe('hidden lifters whose names match a search first (#877)', () => {
  it.each([0, 31, 32, 99, 500])('change nothing a default search finds: %i of them', async (count) => {
    const { suggest, dated, wrapped: ask } = await searching([...numbered('Aa', count, 'WCH'), ZOE]);
    expect(await suggest()).toEqual({ matched_name: null, suggestions: ['Zoe Quillfeather'], results: [], truncated: false, choice: null });
    expect(await dated()).toMatchObject({ suggestions: ['Zoe Quillfeather'], results: [{ name: 'Zoe Quillfeather' }], truncated: false, choice: { kind: 'athlete', name: 'Zoe Quillfeather' } });
    expect(await ask()).toMatchObject({ kind: 'athlete', name: 'Zoe Quillfeather' });
  });

  it('fill all eight suggestions in directory order from between the hidden names', async () => {
    const shown = numbered('Mm', 12, 'USAW');
    const { suggest } = await searching(shown.flatMap((lifter, i) => [...numbered(`L${i}x`, 20, 'BWL'), lifter]));
    expect((await suggest()).suggestions).toEqual(shown.slice(0, 8).map(([name]) => name));
  });

  it('leave a dated search every shown lifter past the thousand names it reads, and its truncated flag counts those alone', async () => {
    const { dated } = await searching([...numbered('Aa', MAX_FALLBACK_NAMES, 'WCH'), ZOE]);
    expect(await dated()).toMatchObject({ results: [{ name: 'Zoe Quillfeather' }], truncated: false });
  });

  it('never count towards the names Wrapped asks to narrow', async () => {
    const hidden = numbered('Aa', 300, 'WCH');
    const under = await searching([...hidden, ...numbered('Mm', WRAPPED_FALLBACK_NAMES - 1, 'USAW')]);
    expect(await under.wrapped()).toMatchObject({ kind: 'ambiguous' });
    const over = await searching([...hidden, ...numbered('Mm', WRAPPED_FALLBACK_NAMES, 'USAW')]);
    expect(await over.wrapped()).toEqual({ kind: 'narrow' });
  });

  it('are all found, in directory order, by a caller that asks for every federation', async () => {
    const lifters = [...numbered('Aa', 40, 'WCH'), ZOE];
    const { suggest, dated } = await searching(lifters);
    expect((await suggest(BOTH_HIDDEN)).suggestions).toEqual(lifters.slice(0, 8).map(([name]) => name));
    expect((await dated(BOTH_HIDDEN)).results).toHaveLength(41);
  });

  it('hide no British lifter from a caller that asks for British names alone', async () => {
    const { suggest } = await searching([...numbered('Aa', 40, 'WCH'), ['Bea Quillfeather', 'BWL'], ZOE]);
    expect((await suggest(['BWL'])).suggestions).toEqual(['Bea Quillfeather', 'Zoe Quillfeather']);
  });
});

describe(`a search of more than ${MAX_SCANNED_NAMES} matching names`, () => {
  const beyond = [...numbered('Aa', 1, 'USAW'), ...numbered('Bb', MAX_SCANNED_NAMES, 'WCH'), ZOE];

  it('answers the shown names it reached, says a dated answer is cut, and asks Wrapped to narrow', async () => {
    const { suggest, dated, wrapped: ask } = await searching(beyond);
    expect((await suggest()).suggestions).toEqual(['Aa0000 Quillfeather']);
    expect(await dated()).toMatchObject({ suggestions: ['Aa0000 Quillfeather'], results: [{ name: 'Aa0000 Quillfeather' }], truncated: true });
    expect(await ask()).toEqual({ kind: 'narrow' });
  });

  it('stays within the index ranges Convex allows one query, with as many shown names as a dated search reads', async () => {
    const { ranges, dated } = await searching([
      ...numbered('Aa', MAX_SCANNED_NAMES - MAX_FALLBACK_NAMES + 1, 'WCH'),
      ...numbered('Mm', MAX_FALLBACK_NAMES, 'USAW'),
    ]);
    await dated();
    expect(ranges.count).toBeGreaterThan(MAX_SCANNED_NAMES);
    expect(ranges.count).toBeLessThan(INDEX_RANGES_ONE_QUERY_MAY_READ);
  });

  it('reads only a few names when the first matches are shown', async () => {
    const { ranges, suggest } = await searching(numbered('Mm', 500, 'USAW'));
    await suggest();
    expect(ranges.count).toBeLessThan(20);
  });
});
