import { fakeMutationCtx, handlerOf, type StoredFile } from './fakeDb';

type Args = Record<string, unknown>;

export function fakeServer<Answer = unknown>(seed: Record<string, Record<string, unknown>[]> = {}, files: StoredFile[] = []) {
  const store = fakeMutationCtx(seed, files);
  const as = (subject: string | null) => {
    const ctx = { ...store.ctx, auth: { getUserIdentity: async () => (subject === null ? null : { subject }) } };
    return (registered: unknown, args: Args = {}) => handlerOf<Args, Answer>(registered)(ctx, args);
  };
  return { ...store, as };
}
