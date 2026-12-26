import { clearHttpValidatorCache } from '@/lib/api/revalidated-reads';
import { resetServerClockForTests } from '@/lib/api/server-clock';
import { setApiTransportForTests } from '@/lib/api/transport';

function resetReads() {
  resetServerClockForTests();
  clearHttpValidatorCache();
}

export function isolateApiTests() {
  beforeEach(() => {
    resetReads();
    jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    setApiTransportForTests(null);
    resetReads();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
}
