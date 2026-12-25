import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { pageRows, readSport80Env, readTablePage, type Sport80Env } from './sport80Pages';
import { daysBetween, isoDaysAfter } from '../../lib/dates';
import { errorMessage } from '../../lib/errors';
import { rowCount } from '../../lib/json';
import { SPORT80_SITES, type Sport80Federation } from '../../lib/sport80Sites';
import { deadline as abortAfter, fetchText, gaveUp, originalError, requested, requestError, retryable, retrying, SLOW_SITE_TIMEOUT_MS, TRANSIENT_RETRY, type RequestError, type RequestGaveUp, type RetryPolicy } from './http';
import { parsing, SourceUnreadable } from './sourceError';

type Dict = Record<string, unknown>;

const MAX_PAGES = 50;
const EVENT_INDEX_PAGE_ROWS = 1000;
const TABLE_PAGE_ROWS = 2000;
export const RANKINGS_PAGE_ROWS = [2000, 1000, 500] as const;
type PageSizes = readonly [first: number, ...smaller: number[]];
const WHOLE_PAGE_ONLY: PageSizes = [RANKINGS_PAGE_ROWS[0]];
export const RANKINGS_UNSPLIT_DAYS = 366;
export const MAX_RANKINGS_RANGES = 64;

export type DateRange = readonly [start: string, end: string];

export type RankingsReading = { deadline?: number; wholeTables?: boolean; retryDroppedConnections?: boolean };

const ONE_TRY: RetryPolicy = { attempts: 1, delayMs: () => 0 };

function droppedConnection(failure: unknown): boolean {
  const error = originalError(failure);
  return retryable(error) || (error instanceof Error && 'cause' in error && retryable(error.cause));
}

type TableRead = { rows: Dict[]; notWhole?: string; shifted?: boolean };

export function halvesOf([start, end]: DateRange, unsplitDays = RANKINGS_UNSPLIT_DAYS): [DateRange, DateRange] | null {
  const days = daysBetween(start, end);
  if (end < start || days <= unsplitDays) return null;
  const firstEnd = isoDaysAfter(start, Math.floor(days / 2));
  return [
    [start, firstEnd],
    [isoDaysAfter(firstEnd, 1), end],
  ];
}

export class Sport80HttpError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
  ) {
    super(`${method} ${path} failed with ${status}`);
  }

  get isServerError(): boolean {
    return this.status >= 500;
  }
}

export class RankingsUnread extends Data.TaggedError('RankingsUnread')<{ message: string }> {
  override readonly name = 'Error';
}

export type Sport80Error = Sport80HttpError | RequestError | RequestGaveUp | SourceUnreadable;

const answerError = (error: unknown): Sport80HttpError | RequestError => (error instanceof Sport80HttpError ? error : requestError(error));

export function tableComplete(rows: number, total: unknown): boolean {
  return rowCount(total) === rows;
}

export function joinPages(pages: readonly Dict[][], total: unknown): TableRead {
  const rows = pages.flat();
  const reported = rowCount(total);
  if (typeof total === 'number' && reported === null) throw new Error(`read ${rows.length} rows of the ${total} the table reports`);
  if (reported === null) return { rows, notWhole: 'the table reports no row count' };
  if (!tableComplete(rows.length, reported)) throw new Error(`read ${rows.length} rows of the ${reported} the table reports`);
  const earlier = new Set<string>();
  for (const page of pages) {
    const keys = page.map((row) => JSON.stringify(row));
    if (keys.some((key) => earlier.has(key))) return { rows, notWhole: 'a row came back on two pages (their order shifted)', shifted: true };
    for (const key of keys) earlier.add(key);
  }
  return { rows };
}

const isServerError = (error: Sport80Error): error is Sport80HttpError => error instanceof Sport80HttpError && error.isServerError;

const rangeFailure = ([start, end]: DateRange, reason: unknown) => new RankingsUnread({ message: `${start} to ${end}: ${errorMessage(reason)}` });

export class Sport80 {
  private constructor(private readonly env: Sport80Env) {}

  static connect(federation: Sport80Federation): Effect.Effect<Sport80, RequestError | SourceUnreadable> {
    return requested((signal) => fetchText(`${SPORT80_SITES[federation].origin}/public/rankings/`, { timeoutMs: SLOW_SITE_TIMEOUT_MS, signal })).pipe(
      Effect.flatMap((page) =>
        parsing(() => {
          const match = /window\.env = ({.*?});/s.exec(page);
          if (!match) throw new Error('sport80: window.env not found on the rankings page');
          return new Sport80(readSport80Env(match[1] ?? ''));
        }),
      ),
    );
  }

  private headers() {
    return {
      'X-API-TOKEN': this.env.SERVICES_API_PUBLIC_KEY,
      authority: this.env.RANKINGS_DOMAIN_URL,
      accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  private request(method: 'GET' | 'POST', address: () => string, payload?: Dict, retry: RetryPolicy = ONE_TRY): Effect.Effect<Dict, Sport80Error> {
    return Effect.gen({ self: this }, function* () {
      const { url, path } = yield* parsing(() => ({ url: address(), path: new URL(address()).pathname }));
      const answer = Effect.tryPromise({
        try: async (signal): Promise<unknown> => {
          const response = await fetch(url, {
            method,
            headers: this.headers(),
            body: payload === undefined ? undefined : JSON.stringify(payload),
            signal: abortAfter(SLOW_SITE_TIMEOUT_MS, signal),
          });
          if (!response.ok) throw new Sport80HttpError(method, path, response.status);
          return await response.json();
        },
        catch: answerError,
      });
      const page = answer.pipe(Effect.flatMap((body) => parsing(() => readTablePage(body))));
      return yield* retrying(page, retry, (error, attempts): Sport80Error => (attempts > 1 && retryable(error) ? gaveUp(path, method)(error, attempts) : error));
    });
  }

  private collate(first: Dict, payload?: Dict, retry: RetryPolicy = ONE_TRY): Effect.Effect<TableRead, Sport80Error> {
    return Effect.gen({ self: this }, function* () {
      const pages: Dict[][] = [yield* parsing(() => pageRows(first))];
      let current = first;
      for (let page = 1; typeof current.next_page_url === 'string' && current.next_page_url; page++) {
        const next = current.next_page_url;
        if (page > MAX_PAGES) return yield* new SourceUnreadable({ message: `table has over ${MAX_PAGES} pages` });
        const read = yield* this.request('POST', () => next, payload, retry);
        pages.push(yield* parsing(() => pageRows(read)));
        current = read;
      }
      return yield* parsing(() => joinPages(pages, first.total));
    });
  }

  private table(path: string, pageSize: number, payload?: Dict, retry?: RetryPolicy): Effect.Effect<TableRead, Sport80Error> {
    return this.request('POST', () => this.url(path, pageSize), payload, retry).pipe(Effect.flatMap((first) => this.collate(first, payload, retry)));
  }

  private url(path: string, rows?: number): string {
    const query = rows === undefined ? '' : `?p=0&l=${rows}&s=`;
    return new URL(`${path}${query}`, this.env.RANKINGS_DOMAIN_URL).toString();
  }

  eventIndex(year: number): Effect.Effect<Dict[], Sport80Error> {
    const payload = { date_range_start: `${year}-01-01`, date_range_end: `${year}-12-31` };
    return this.table('/api/events/table/data', EVENT_INDEX_PAGE_ROWS, payload).pipe(Effect.map(({ rows }) => rows));
  }

  eventResults(eventId: string): Effect.Effect<{ rows: Dict[]; notWhole?: string }, Sport80Error> {
    return this.table(`/api/events/${eventId}/table/data`, TABLE_PAGE_ROWS);
  }

  rankingsTable(): Effect.Effect<Dict, Sport80Error> {
    return this.request('GET', () => this.url('/api/categories/rankings/table'));
  }

  private rankingsRange(classId: number, [start, end]: DateRange, [pageSize, ...smaller]: PageSizes, retry: RetryPolicy): Effect.Effect<TableRead, Sport80Error> {
    const payload = { date_range_start: start, date_range_end: end, weight_class: classId };
    const read = (rows: number) => this.table('/api/categories/all/rankings/table/data', rows, payload, retry);
    return smaller.reduce((asked, rows) => asked.pipe(Effect.catchIf(isServerError, () => read(rows))), read(pageSize));
  }

  rankings(
    classId: number,
    start: string,
    end: string,
    { deadline = Infinity, wholeTables = false, retryDroppedConnections = false }: RankingsReading = {},
  ): Effect.Effect<Dict[], RankingsUnread> {
    const dropped = (error: Sport80Error) => retryDroppedConnections && droppedConnection(error);
    const retry: RetryPolicy = retryDroppedConnections
      ? { ...TRANSIENT_RETRY, retryIf: (error) => retryable(error) && Date.now() < deadline }
      : ONE_TRY;
    return Effect.gen({ self: this }, function* () {
      const pending: DateRange[] = [[start, end]];
      const parts: Dict[][] = [];
      for (let asked = 0; asked < MAX_RANKINGS_RANGES; asked++) {
        const range = pending.shift();
        if (range === undefined) return parts.flat();
        if (Date.now() >= deadline) return yield* rangeFailure(range, `not read in time, with ${pending.length} more range(s) after it`);
        const halves = halvesOf(range);
        const read = yield* Effect.result(this.rankingsRange(classId, range, halves ? WHOLE_PAGE_ONLY : RANKINGS_PAGE_ROWS, retry));
        if (Result.isFailure(read)) {
          const error = read.failure;
          if (!halves || !(isServerError(error) || dropped(error))) return yield* rangeFailure(range, error);
          pending.unshift(...halves);
          continue;
        }
        const table = read.success;
        if (table.notWhole === undefined || !wholeTables) {
          parts.push(table.rows);
          continue;
        }
        const smaller = table.shifted ? halvesOf(range, 0) : null;
        if (!smaller) return yield* rangeFailure(range, table.notWhole);
        pending.unshift(...smaller);
      }
      const [unread] = pending;
      if (unread === undefined) return parts.flat();
      return yield* rangeFailure(unread, `still not read after ${MAX_RANKINGS_RANGES} ranges were asked, with ${pending.length - 1} more after it`);
    });
  }

  athleteResults(athleteId: string): Effect.Effect<Dict[], Sport80Error> {
    return this.table(`/api/athletes/${athleteId}/table/data`, TABLE_PAGE_ROWS).pipe(Effect.map(({ rows }) => rows));
  }
}
