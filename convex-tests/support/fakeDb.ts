import { getFunctionName } from 'convex/server';
import schema from '../../convex/schema';
import { itemAt } from '../../convex/lib/json';
import { setPremiumModeForTests } from '../../convex/lib/access';

type Doc = Record<string, unknown> & { _id: string; _creationTime: number };
type Predicate = (doc: Doc) => boolean;

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  const rank = (value: unknown) =>
    value === undefined ? 0 : value === null ? 1 : typeof value === 'number' ? 3 : typeof value === 'boolean' ? 4 : typeof value === 'string' ? 5 : 6;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'number' || typeof a === 'boolean') return Number(a) - Number(b);
  return 0;
}

const compareTuples = (a: readonly unknown[], b: readonly unknown[]) => {
  for (let i = 0; i < a.length; i++) {
    const order = compareValues(a[i], b[i]);
    if (order !== 0) return order;
  }
  return 0;
};

function indexFields(table: string, index: string): string[] {
  const definition = (schema.tables as Record<string, { ' indexes'(): { indexDescriptor: string; fields: string[] }[] }>)[table];
  return definition?.[' indexes']().find((i) => i.indexDescriptor === index)?.fields ?? [];
}

export function fakeDb(seed: Record<string, Record<string, unknown>[]> = {}) {
  const tables = new Map<string, Doc[]>();
  const reads = { count: 0, queries: new Map<string, number>() };
  let next = 0;
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };
  const locate = (id: string) => {
    for (const docs of tables.values()) {
      const at = docs.findIndex((doc) => doc._id === id);
      if (at !== -1) return { docs, at };
    }
    return null;
  };
  const find = (id: string) => {
    const found = locate(id);
    if (!found) throw new Error(`no document ${id}`);
    return found;
  };
  const insert = async (name: string, value: Record<string, unknown>) => {
    const _id = `${name}:${next++}`;
    const doc: Doc = { ...value, _id, _creationTime: next };
    for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
    table(name).push(doc);
    return _id;
  };
  for (const [name, docs] of Object.entries(seed)) for (const doc of docs) void insert(name, doc);

  function query(name: string) {
    reads.queries.set(name, (reads.queries.get(name) ?? 0) + 1);
    const predicates: Predicate[] = [];
    let fields: string[] = [];
    let descending = false;
    const keyOf = (doc: Doc) => [...fields.map((field) => doc[field]), doc._creationTime];
    const matches = (doc: Doc) => predicates.every((p) => p(doc));
    const compare = (a: Doc, b: Doc) => {
      for (const field of fields) {
        const order = compareValues(a[field], b[field]);
        if (order !== 0) return descending ? -order : order;
      }
      return descending ? b._creationTime - a._creationTime : a._creationTime - b._creationTime;
    };
    const results = () => table(name).filter(matches).sort(compare);
    const copy = (doc: Doc) => {
      reads.count += 1;
      return { ...doc };
    };
    const chain = {
      withIndex(index: string, build?: (q: unknown) => unknown) {
        fields = indexFields(name, index);
        const range = (test: (order: number) => boolean) => (field: string, value: unknown) => {
          predicates.push((doc) => test(compareValues(doc[field], value)));
          return q;
        };
        const q = {
          eq: range((order) => order === 0),
          gt: range((order) => order > 0),
          gte: range((order) => order >= 0),
          lt: range((order) => order < 0),
          lte: range((order) => order <= 0),
        };
        build?.(q);
        return chain;
      },
      order(direction: 'asc' | 'desc') {
        descending = direction === 'desc';
        return chain;
      },
      filter(build: (q: unknown) => Predicate) {
        const value = (operand: unknown, doc: Doc) => (typeof operand === 'object' && operand !== null && 'field' in operand ? doc[(operand as { field: string }).field] : operand);
        const q = {
          field: (field: string) => ({ field }),
          eq: (a: unknown, b: unknown) => (doc: Doc) => value(a, doc) === value(b, doc),
          neq: (a: unknown, b: unknown) => (doc: Doc) => value(a, doc) !== value(b, doc),
          and: (...all: Predicate[]) => (doc: Doc) => all.every((predicate) => predicate(doc)),
        };
        predicates.push(build(q));
        return chain;
      },
      collect: async () => results().map(copy),
      take: async (n: number) => results().slice(0, n).map(copy),
      first: async () => {
        let first: Doc | undefined;
        for (const doc of table(name)) {
          if (matches(doc) && (!first || compare(doc, first) < 0)) first = doc;
        }
        return first ? copy(first) : null;
      },
      unique: async () => {
        const rows = results();
        if (rows.length > 1) throw new Error(`unique() matched ${rows.length} ${name} documents`);
        return rows[0] ? copy(rows[0]) : null;
      },
      paginate: async ({ cursor, numItems }: { cursor: string | null; numItems: number }) => {
        const after = cursor === null ? null : (JSON.parse(cursor) as unknown[]);
        const rows = results().filter((doc) => after === null || compareTuples(keyOf(doc), after) * (descending ? -1 : 1) > 0);
        const page = rows.slice(0, numItems);
        const last = page[page.length - 1];
        return {
          page: page.map(copy),
          isDone: rows.length <= numItems,
          continueCursor: last ? JSON.stringify(keyOf(last)) : (cursor ?? JSON.stringify([])),
        };
      },
    };
    return chain;
  }

  const db = {
    query,
    insert,
    get: async (id: string) => {
      const found = locate(id);
      if (found) reads.count += 1;
      return found ? { ...found.docs[found.at] } : null;
    },
    normalizeId: (name: string, id: string) => (id.startsWith(`${name}:`) ? id : null),
    patch: async (id: string, fields: Record<string, unknown>) => {
      const { docs, at } = find(id);
      const doc = { ...itemAt(docs, at), ...fields };
      for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
      docs[at] = doc;
    },
    replace: async (id: string, value: Record<string, unknown>) => {
      const { docs, at } = find(id);
      const { _id, _creationTime } = itemAt(docs, at);
      const doc: Doc = { ...value, _id, _creationTime };
      for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
      docs[at] = doc;
    },
    delete: async (id: string) => {
      const { docs, at } = find(id);
      docs.splice(at, 1);
    },
  };
  const rows = (name: string) => table(name).map(({ _id: _i, _creationTime: _c, ...doc }) => doc);
  const docs = (name: string) => table(name).map((doc) => ({ ...doc }));
  return { db, rows, docs, reads };
}

export const ANONYMOUS_AUTH = { getUserIdentity: async () => null };

export type StoredFile = { _id: string; _creationTime: number; size: number; contentType?: string };

export function fakeStorage(files: StoredFile[] = []) {
  const stored = new Map(files.map((file) => [file._id, { ...file }]));
  let uploads = 0;
  const system = {
    get: async (table: string, id: string) => (table === '_storage' && stored.has(id) ? { ...stored.get(id)! } : null),
    normalizeId: (table: string, id: string) => (table === '_storage' && id.startsWith('_storage:') ? id : null),
    query: (table: string) => {
      if (table !== '_storage') throw new Error(`fake system table ${table} is not supported`);
      const predicates: ((file: StoredFile) => boolean)[] = [];
      const chain = {
        withIndex(_index: string, build?: (q: unknown) => unknown) {
          const q = {
            gt: (field: '_creationTime', value: number) => (predicates.push((file) => file[field] > value), q),
            lt: (field: '_creationTime', value: number) => (predicates.push((file) => file[field] < value), q),
          };
          build?.(q);
          return chain;
        },
        take: async (n: number) =>
          [...stored.values()]
            .filter((file) => predicates.every((p) => p(file)))
            .sort((a, b) => a._creationTime - b._creationTime)
            .slice(0, n)
            .map((file) => ({ ...file })),
      };
      return chain;
    },
  };
  const storage = {
    generateUploadUrl: async () => `https://upload.example/${uploads++}`,
    getUrl: async (id: string) => (stored.has(id) ? `https://files.example/${id}` : null),
    delete: async (id: string) => {
      if (!stored.delete(id)) throw new Error(`no stored file ${id}`);
    },
  };
  return { system, storage, storedIds: () => [...stored.keys()] };
}

export function fakeMutationCtx(seed: Record<string, Record<string, unknown>[]> = {}, files: StoredFile[] = []) {
  const store = fakeDb(seed);
  const { system, storage, storedIds } = fakeStorage(files);
  const scheduled: { name: string; delayMs: number; args: unknown }[] = [];
  const scheduler = {
    runAfter: async (delayMs: number, fn: unknown, args: unknown) => {
      scheduled.push({ name: getFunctionName(fn as never), delayMs, args });
    },
  };
  return { ...store, ctx: { db: { ...store.db, system }, storage, scheduler, auth: ANONYMOUS_AUTH }, scheduled, storedIds };
}

export function handlerOf<Args, Result = unknown>(registered: unknown): (ctx: unknown, args: Args) => Promise<Result> {
  const handler =
    (typeof registered === 'function' || (typeof registered === 'object' && registered !== null)) && '_handler' in registered
      ? registered._handler
      : undefined;
  if (typeof handler !== 'function') throw new Error('Missing Convex handler');
  return handler as (ctx: unknown, args: Args) => Promise<Result>;
}

export function answerPremiumReadsWithoutAPass(): void {
  beforeEach(() => setPremiumModeForTests('log'));
  afterEach(() => setPremiumModeForTests(null));
}
