import { readWireFixture, wireAnswer } from '../../../convex-tests/wireFixture';
import { federationRecordsResource } from '@/lib/database/fetch-records';
import { standardsResource } from '@/lib/database/fetch-standards';
import { wsoRecordsResource } from '@/lib/database/fetch-wso-records';
import { itemAt } from '@/test-support/checked-access';
import { isClockCall } from '@/test-support/json-transport-stub';
import { subscribeTestUser } from '@/test-support/subscriber';
import { setApiTransportForTests } from '@/test-support/promised-transport';
import { promised } from '@/test-support/promising';

jest.mock('@/lib/networkUtils', () => jest.requireActual('@/test-support/mocked-network'));

const SERVER_ORDER = ['88+kg', '94kg'];

const weightClasses = (rows: readonly { weightClass: string }[] | undefined) => rows?.map((row) => row.weightClass);

function serve(fn: string): void {
  const fixture = readWireFixture(fn);
  setApiTransportForTests(async (call) => {
    if (isClockCall(call)) return Date.now();
    if (call.fn !== fn) throw new Error(`unexpected call to ${call.fn}`);
    return wireAnswer(fixture, itemAt(fixture.answers, 0).body);
  });
}

describe("the app keeps the server's weight-class order (fixtures/wire)", () => {
  beforeEach(subscribeTestUser);
  afterEach(() => setApiTransportForTests(null));

  it('lists records as the server sent them', async () => {
    serve('reference:records');
    const { data } = await promised(federationRecordsResource.revalidate('USAW'));
    expect(weightClasses(data.Senior?.Men)).toEqual(SERVER_ORDER);
  });

  it('lists standards as the server sent them', async () => {
    serve('reference:standards');
    const { data } = await promised(standardsResource.revalidate());
    expect(weightClasses(data.junior?.men)).toEqual(['88kg', ...SERVER_ORDER]);
  });

  it('lists WSO records as the server sent them', async () => {
    serve('reference:wsoRecords');
    const { data } = await promised(wsoRecordsResource.revalidate('Carolina', 'Senior', 'Men'));
    expect(weightClasses(data.Senior?.Men)).toEqual(SERVER_ORDER);
  });
});
