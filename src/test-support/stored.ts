import AsyncStorage from "@react-native-async-storage/async-storage";

import { deferred, flushPromises } from "@/test-support/async";

type InMemoryStorage = { __INTERNAL_MOCK_STORAGE__: Record<string, string> };

export function storedItems(): Record<string, string> {
  return (AsyncStorage as unknown as InMemoryStorage).__INTERNAL_MOCK_STORAGE__;
}

export function storedItem(key: string): string | undefined {
  return storedItems()[key];
}

export function storedJson(key: string): unknown {
  const raw = storedItem(key);
  return raw === undefined ? undefined : JSON.parse(raw);
}

export function storedKeys(): string[] {
  return Object.keys(storedItems());
}

export function isStored(key: string): boolean {
  return storedItem(key) !== undefined;
}

export function storeItem(key: string, value: string): void {
  storedItems()[key] = value;
}

export function seedStorage(entries: Record<string, string>): void {
  Object.assign(storedItems(), entries);
}

export function removeStoredItem(key: string): void {
  delete storedItems()[key];
}

export function clearStorage(): void {
  for (const key of storedKeys()) removeStoredItem(key);
}

export function failNextWriteOf(keyPrefix: string, message = "SQLITE_FULL"): void {
  const setItem = jest.mocked(AsyncStorage.setItem);
  const setMany = jest.mocked(AsyncStorage.setMany);
  const writeOne = setItem.getMockImplementation()!;
  const writeMany = setMany.getMockImplementation()!;
  const failFor = (keys: string[]) => {
    if (!keys.some((key) => key.startsWith(keyPrefix))) return;
    setItem.mockImplementation(writeOne);
    setMany.mockImplementation(writeMany);
    throw new Error(message);
  };
  setItem.mockImplementation(async (key, value) => {
    failFor([key]);
    return writeOne(key, value);
  });
  setMany.mockImplementation(async (entries) => {
    failFor(Object.keys(entries));
    return writeMany(entries);
  });
}

export async function whileRemovalsFail(keys: readonly string[], work: () => Promise<void>): Promise<void> {
  const removeItem = jest.mocked(AsyncStorage.removeItem);
  const removeMany = jest.mocked(AsyncStorage.removeMany);
  const removeOne = removeItem.getMockImplementation()!;
  const removeSeveral = removeMany.getMockImplementation()!;
  const refuseStuck = (removed: readonly string[]) => {
    if (removed.some((key) => keys.includes(key))) throw new Error("disk");
  };
  removeItem.mockImplementation(async (key) => {
    refuseStuck([key]);
    return removeOne(key);
  });
  removeMany.mockImplementation(async (removed) => {
    refuseStuck(removed);
    return removeSeveral(removed);
  });
  try {
    await work();
  } finally {
    removeItem.mockImplementation(removeOne);
    removeMany.mockImplementation(removeSeveral);
  }
}

export async function whileReadFails(key: string, work: () => Promise<void>): Promise<void> {
  const getItem = jest.mocked(AsyncStorage.getItem);
  const read = getItem.getMockImplementation()!;
  getItem.mockImplementation((asked) => asked === key ? Promise.reject(new Error("disk")) : read(asked));
  try {
    await work();
  } finally {
    getItem.mockImplementation(read);
  }
}

export function holdNextRead(): () => void {
  const gate = deferred<void>();
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async (key) => {
    const value = storedItem(key) ?? null;
    await gate.promise;
    return value;
  });
  return () => gate.resolve();
}

export async function whileFirstReads(first: () => Promise<unknown>, second: () => Promise<unknown>): Promise<void> {
  const release = holdNextRead();
  const both = Promise.all([first(), second()]);
  await flushPromises();
  release();
  await both;
}
