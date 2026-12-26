import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { api } from '../../convex/_generated/api';
import { advanceClock, chaosBackend, installChaosClock, type ChaosBackend } from './world';

const users = ['first', 'second'] as const;
const clock = installChaosClock(Date.parse('2026-06-12T12:00:00Z'));
const change = fc.record({
  user: fc.constantFrom(...users),
  meet: fc.constantFrom('Spring Open', 'Fall Open'),
  number: fc.integer({ min: 1, max: 3 }),
  kind: fc.constantFrom('put', 'put', 'delete', 'resetMeet', 'resetAll'),
  delay: fc.integer({ min: 0, max: 12 }),
});

type Change = typeof change extends fc.Arbitrary<infer T> ? T & { rev: number } : never;
const sessionId = (edit: Change) => `${edit.meet}/${edit.number}`;

async function deliver(backend: ChaosBackend, edit: Change, ackThrough?: number) {
  const client = backend.withIdentity({ subject: edit.user });
  const revision = { device: 'same-phone', rev: edit.rev, ...(ackThrough !== undefined && { ackThrough }) };
  if (edit.kind === 'resetAll' || edit.kind === 'resetMeet') {
    const scope = edit.kind === 'resetAll' ? {} : { meet: edit.meet };
    await client.mutation(api.users.deleteSavedSessions, { ...revision, ...scope });
  } else if (edit.kind === 'delete') {
    await client.mutation(api.users.deleteSavedSession, { ...revision, sessionId: sessionId(edit) });
  } else {
    await client.mutation(api.users.putSavedSession, {
      ...revision, sessionId: sessionId(edit), meet: edit.meet, platform: 'Blue',
      session_number: edit.number, notes: String(edit.rev),
    });
  }
  advanceClock(1);
}

function inEditingOrder(edits: Change[], user: string) {
  const expected = new Map<string, Change>();
  for (const edit of edits) {
    if (edit.user !== user) continue;
    if (edit.kind === 'put') expected.set(sessionId(edit), edit);
    if (edit.kind === 'delete') expected.delete(sessionId(edit));
    if (edit.kind === 'resetAll') expected.clear();
    if (edit.kind === 'resetMeet') {
      for (const [id, saved] of expected) if (saved.meet === edit.meet) expected.delete(id);
    }
  }
  return [...expected.values()].map((edit) => [sessionId(edit), String(edit.rev)]).sort();
}

async function checkAccounts(backend: ChaosBackend, edits: Change[]) {
  for (const user of users) {
    const client = backend.withIdentity({ subject: user });
    const { sessions } = await client.query(api.users.savedSessions, {});
    const saved = sessions.map((row) => [row.session_id, row.notes]).sort();
    expect(saved).toEqual(inEditingOrder(edits, user));
  }
}

it('delayed deliveries and lost acknowledgements converge to the edits each user made in order', async () => {
  await fc.assert(fc.asyncProperty(fc.array(change, { minLength: 4, maxLength: 28 }), async (changes) => {
    clock.restartClock();
    const backend = chaosBackend();
    const edits = changes.map((edit, index) => ({ ...edit, rev: index + 1 }));
    const deliveries = [...edits].sort((a, b) => (a.rev + a.delay) - (b.rev + b.delay));
    for (const edit of deliveries) await deliver(backend, edit);
    await checkAccounts(backend, edits);
    for (const edit of deliveries.reverse()) await deliver(backend, edit);
    await checkAccounts(backend, edits);
  }));
});

it('compacts confirmed writes without reopening other devices to delayed replay', async () => {
  clock.restartClock();
  const backend = chaosBackend();
  const first = { user: 'first', meet: 'Spring Open', number: 1, delay: 0 } as const;
  const save = { ...first, kind: 'put', rev: 1 } as const;
  const reset = { ...first, kind: 'resetMeet', rev: 2 } as const;
  await deliver(backend, save);
  await deliver(backend, reset);
  advanceClock(30 * 86_400_000);
  const client = backend.withIdentity({ subject: first.user });
  await client.mutation(api.users.putSavedSession, {
    device: 'tablet', rev: 1, sessionId: sessionId(save), meet: first.meet, platform: 'Blue', session_number: 1, notes: 'tablet',
  });
  await deliver(backend, reset);
  await deliver(backend, { ...save, number: 2, kind: 'delete', rev: 3 }, 2);
  await deliver(backend, save);
  await deliver(backend, reset);
  const { sessions } = await client.query(api.users.savedSessions, {});
  expect(sessions).toMatchObject([{ session_id: sessionId(save), notes: 'tablet' }]);
});
