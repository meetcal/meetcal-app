import { setApiTransportForTests } from '@/test-support/promised-transport';
import { jsonTransportStub } from '@/test-support/json-transport-stub';
import { readCopy, saveCopy } from '@/test-support/offline-cache';
import { subscribeTestUser } from '@/test-support/subscriber';

export const mockGetJsonArray = jest.fn();

export function answerReferenceReads(): void {
  beforeAll(() => {
    setApiTransportForTests(jsonTransportStub((path, query) => mockGetJsonArray(path, query)));
  });
  beforeEach(() => {
    jest.clearAllMocks();
    subscribeTestUser();
    saveCopy.mockImplementation(async (_key: string, data: unknown) => ({ data, lastSynced: 1 }));
    readCopy.mockResolvedValue(null);
  });
  afterAll(() => {
    setApiTransportForTests(null);
  });
}
