import type { Meet } from '@/data/types/meet';
import { attempting } from '@/lib/effects';

export const mockedMeetsStorage = (stored: () => Promise<Meet[]>) => ({
  cachedMeets: attempting(stored),
  meetsListSaved: () => attempting(async () => {}),
});

export const mockedMeetsRequests = (listed: () => Promise<Meet[]>, named: (name: string) => Promise<Meet | null>) => ({
  meetsList: attempting(listed),
  meetByName: (name: string) => attempting(() => named(name)),
});
