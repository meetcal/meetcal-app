import { ConvexError } from 'convex/values';

export type Refusal = { status: number; error: string };

type Work = Promise<unknown> | (() => unknown);

export async function failureOf(work: Work): Promise<Refusal | 'ok'> {
  try {
    await (typeof work === 'function' ? work() : work);
    return 'ok';
  } catch (error) {
    if (error instanceof ConvexError) return error.data as Refusal;
    throw error;
  }
}

export async function statusOf(work: Work): Promise<number | 'ok'> {
  const failure = await failureOf(work);
  return failure === 'ok' ? 'ok' : failure.status;
}
