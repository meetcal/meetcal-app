import * as Effect from 'effect/Effect';

import { OLD_FORMATS, type OldFormat } from '../../src/lib/old-formats';
import type { Gh } from '../effects/gh';
import { expiredFormats, fileExpiredFormatIssues, OLD_FORMAT_ISSUE_LABEL } from './expired';

const format = (readUntil: string): OldFormat => ({ stored: 'Rows', shippedWithoutWriterOn: '2026-01-01', writerRemovedBy: 'abc1234', readUntil });

const monthsLater = (date: string, months: number) => {
  const later = new Date(`${date}T00:00:00Z`);
  later.setUTCMonth(later.getUTCMonth() + months);
  return later.toISOString().slice(0, 10);
};

type FiledIssue = { title: string; state: 'open' | 'closed' };

const recordingGh = (issues: readonly FiledIssue[]) => {
  const calls: string[][] = [];
  const gh: Gh = (args) =>
    Effect.sync(() => {
      calls.push([...args]);
      if (args[1] !== 'list') return '';
      const state = args[args.indexOf('--state') + 1];
      return JSON.stringify(issues.filter((issue) => state === 'all' || issue.state === state).map(({ title }) => ({ title })));
    });
  return { gh, created: () => calls.filter((args) => args[1] === 'create' && args[0] === 'issue'), calls };
};

describe('OLD_FORMATS', () => {
  const USER_DATA = new Set(['savedSessionsBeforeTheOutbox']);

  it.each(Object.entries(OLD_FORMATS))('reads %s for a year when it is the user’s own data, else six months', (name, { shippedWithoutWriterOn, readUntil }) => {
    expect(readUntil).toBe(monthsLater(shippedWithoutWriterOn, USER_DATA.has(name) ? 12 : 6));
  });
});

describe('the first shipped build without a writer', () => {
  const FIRST_BUILD_KNOWN_TO_HOLD_THE_SEPTEMBER_FIXES = '2026-10-14';

  it.each(['subscriptionCacheInAsyncStorage', 'savedSessionsBeforeTheOutbox', 'athleteBestsWithoutVersion', 'athleteKeysBeforeNfc'] as const)(
    'dates %s from iOS build 193',
    (name) => {
      expect(OLD_FORMATS[name].shippedWithoutWriterOn).toBe(FIRST_BUILD_KNOWN_TO_HOLD_THE_SEPTEMBER_FIXES);
    },
  );
});

describe('expiredFormats', () => {
  it('names a format from the day its reader may go', () => {
    const formats = { gone: format('2026-06-30'), today: format('2026-07-01'), kept: format('2026-07-02') };
    expect(expiredFormats(formats, '2026-07-01').map(({ name }) => name)).toEqual(['gone', 'today']);
  });
});

describe('fileExpiredFormatIssues', () => {
  const expired = expiredFormats({ first: format('2026-06-01'), second: format('2026-06-02') }, '2026-07-01');

  it.each(['open', 'closed'] as const)('opens one labelled issue for each expired format, but none again for an %s one', (state) => {
    const { gh, created } = recordingGh([{ title: 'Stop reading the old stored format first', state }]);

    expect(Effect.runSync(fileExpiredFormatIssues(expired, gh))).toEqual(['second']);

    expect(created()).toHaveLength(1);
    expect(created()[0]).toEqual(expect.arrayContaining(['Stop reading the old stored format second', OLD_FORMAT_ISSUE_LABEL]));
  });

  it('asks GitHub nothing when no format is past its date', () => {
    const { gh, calls } = recordingGh([]);
    expect(Effect.runSync(fileExpiredFormatIssues([], gh))).toEqual([]);
    expect(calls).toEqual([]);
  });
});
