import { readFromProject } from '@/test-support/project-files';
import { POLICY_EFFECTIVE_DATES, policyVersionsAt } from '../convex/lib/policies';
import { isDue, record } from '../convex/policyAcceptances';
import { statusOf } from './support/errors';
import { fakeMutationCtx, handlerOf } from './support/fakeDb';
import { clerk } from './support/identity';

const NOW = Date.UTC(2027, 0, 5, 12);
const VERSIONS = policyVersionsAt(NOW);

function signedIn(userId: string) {
  const { ctx, rows } = fakeMutationCtx();
  const accept = (acceptedAt: unknown) => handlerOf(record)({ ...ctx, auth: { getUserIdentity: async () => clerk(userId) } }, { acceptedAt });
  return { accept, accepted: () => rows('policy_acceptances') };
}

beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
afterEach(() => jest.restoreAllMocks());

it('records who accepted, when, and which versions', async () => {
  const { accept, accepted } = signedIn('ana');
  await expect(accept(NOW - 5_000)).resolves.toEqual({ terms_version: VERSIONS.termsVersion, privacy_version: VERSIONS.privacyVersion, accepted_at: NOW - 5_000 });
  expect(accepted()).toEqual([expect.objectContaining({ userId: 'ana', acceptedAt: NOW - 5_000, recordedAt: NOW, ...VERSIONS })]);
});

it('keeps the first record when the app sends it again', async () => {
  const { accept, accepted } = signedIn('ana');
  await accept(NOW - 5_000);
  await expect(accept(NOW - 1_000)).resolves.toMatchObject({ accepted_at: NOW - 5_000 });
  expect(accepted()).toHaveLength(1);
});

it('never records an acceptance in the future of a device with a fast clock', async () => {
  const { accept, accepted } = signedIn('ana');
  await accept(NOW + 60_000);
  expect(accepted()).toEqual([expect.objectContaining({ acceptedAt: NOW })]);
});

it.each([undefined, 'now', Number.NaN, 0])('refuses %s as a time', async (acceptedAt) => {
  const { accept, accepted } = signedIn('ana');
  expect(await statusOf(accept(acceptedAt))).toBe(400);
  expect(accepted()).toEqual([]);
});

it('refuses a caller who is not signed in', async () => {
  const { ctx } = fakeMutationCtx();
  expect(await statusOf(handlerOf(record)({ ...ctx, auth: { getUserIdentity: async () => null } }, { acceptedAt: NOW }))).toBe(401);
});

describe('whether an account still has to agree', () => {
  const STARTED = Date.parse(POLICY_EFFECTIVE_DATES.terms[0]);
  const due = (ctx: object, accountCreatedAt: number) => handlerOf(isDue)({ ...ctx, auth: { getUserIdentity: async () => clerk('ana') } }, { accountCreatedAt });

  it('never asks an account from before the policies took effect', async () => {
    await expect(due(fakeMutationCtx().ctx, STARTED - 1)).resolves.toEqual({ due: false });
  });

  it('asks a newer account until its own acceptance is recorded', async () => {
    const other = { userId: 'bo', acceptedAt: STARTED, recordedAt: STARTED, ...VERSIONS };
    await expect(due(fakeMutationCtx({ policy_acceptances: [other] }).ctx, STARTED)).resolves.toEqual({ due: true });
    await expect(due(fakeMutationCtx({ policy_acceptances: [other, { ...other, userId: 'ana' }] }).ctx, STARTED)).resolves.toEqual({ due: false });
  });

  it('refuses a caller who is not signed in', async () => {
    expect(await statusOf(handlerOf(isDue)({ ...fakeMutationCtx().ctx, auth: { getUserIdentity: async () => null } }, { accountCreatedAt: STARTED }))).toBe(401);
  });
});

it('gives an acceptance the version in force on its day', () => {
  const [first] = POLICY_EFFECTIVE_DATES.terms;
  expect(policyVersionsAt(0).termsVersion).toBe(first);
  expect(policyVersionsAt(Date.parse(`${first}T00:00:00Z`)).termsVersion).toBe(first);
});

it.each(['terms', 'privacy'] as const)('records the version the website shows for the %s', (policy) => {
  const page = readFromProject('web', `shells/${policy}.html`);
  const [, shown] = /Effective Date: ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(page.replace(/<[^>]*>/g, '')) ?? [];
  const dates: readonly string[] = POLICY_EFFECTIVE_DATES[policy];
  expect(new Date(`${shown} UTC`).toISOString().slice(0, 10)).toBe(dates[dates.length - 1]);
});
