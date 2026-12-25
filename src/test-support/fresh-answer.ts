import { freshValue, type TaggedAnswer } from '@/lib/api/revalidated-reads';

export const freshAnswer = async <T>(answer: Promise<TaggedAnswer<T>>): Promise<T> => freshValue(await answer, 'the test');
