import * as Effect from 'effect/Effect';

import { OLD_FORMATS, type OldFormat } from '../../src/lib/old-formats';
import type { Gh } from '../effects/gh';
import { expiredFormats, fileExpiredFormatIssues, OLD_FORMAT_ISSUE_LABEL } from './expired';

const format = (readUntil: string): OldFormat => ({ stored: 'Rows', lastWritten: '2026-01-01', lastWrittenBy: 'abc1234', readUntil });

const monthsLater = (date: string, months: number) => {
  const later = new Date(`${date}T00:00:00Z`);
  later.setUTCMonth(later.getUTCMonth() + months);
  return later.toISOString().slice(0, 10);
};

const recordingGh = (openTitles: readonly string[]) => {
  const calls: string[][] = [];
  const gh: Gh = (args) =>
    Effect.sync(() => {
      calls.push([...args]);
      return args[1] === 'list' ? JSON.stringify(openTitles.map((title) => ({ title }))) : '';
    });
  return { gh, created: () => calls.filter((args) => args[1] === 'create' && args[0] === 'issue'), calls };
};

describe('OLD_FORMATS', () => {
  const USER_DATA = new Set(['savedSessionsBeforeTheOutbox']);

  it.each(Object.entries(OLD_FORMATS))('reads %s for a year when it is the user’s own data, else six months', (name, { lastWritten, readUntil }) => {
    expect(readUntil).toBe(monthsLater(lastWritten, USER_DATA.has(name) ? 12 : 6));
  });
});

describe('expiredFormats', () => {
  it('names a format from the day its reader may go', () => {
    const formats = { gone: format('2026-06-30'), today: format('2026-07-01'), kept: format('2026-07-02') };
    expect(expiredFormats(formats, '2026-07-01').map(({ name }) => name)).toEqual(['gone', 'today']);
  });
});

describe('fileExpiredFormatIssues', () => {
  const expired = expiredFormats({ first: format('2026-06-01'), second: format('2026-06-02') }, '2026-07-01');

  it('opens one labelled issue for each expired format that has none open', () => {
    const { gh, created } = recordingGh(['Stop reading the old stored format first']);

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
