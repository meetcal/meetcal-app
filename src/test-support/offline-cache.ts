import { attempting } from '@/lib/effects';

const { OFFLINE_CACHE_KEYS } = jest.requireActual<typeof import('@/lib/database/offline-cache')>('@/lib/database/offline-cache');

const readCopy = jest.fn();
const saveCopy = jest.fn();

const offlineCopy = (...asked: unknown[]) => attempting(() => readCopy(...asked));
const offlineCopySaved = (...asked: unknown[]) => attempting(() => saveCopy(...asked));

export { OFFLINE_CACHE_KEYS, offlineCopy, offlineCopySaved, readCopy, saveCopy };
