import type { AthleteMeetResult } from '@/data/types/athletes';
import { calculateAthleteMakeRates } from '@/lib/athlete-make-rates';

function row(overrides: Partial<AthleteMeetResult> = {}): AthleteMeetResult {
  return {
    event_id: 'e1',
    meet: 'Test Open',
    date: '2026-03-01',
    name: 'Test Athlete',
    age: 25,
    body_weight: 81,
    snatch1: null,
    snatch2: null,
    snatch3: null,
    snatch_best: null,
    cj1: null,
    cj2: null,
    cj3: null,
    cj_best: null,
    total: null,
    ...overrides,
  };
}

describe('calculateAthleteMakeRates', () => {
  it('scores makes and misses overall and by attempt number', () => {
    const rates = calculateAthleteMakeRates([
      row({ snatch1: 100, snatch2: -105, snatch3: 105, cj1: 120, cj2: 125, cj3: -130 }),
      row({ snatch1: -100, snatch2: 100, snatch3: -104, cj1: 120, cj2: -126, cj3: -126 }),
    ]);

    expect(rates.totalSnatchAttempts).toBe(6);
    expect(rates.snatchMakeRate).toBeCloseTo(50);
    expect(rates.snatchAttemptRates.attempt1).toEqual({ makes: 1, total: 2, rate: 50 });
    expect(rates.snatchAttemptRates.attempt2).toEqual({ makes: 1, total: 2, rate: 50 });
    expect(rates.snatchAttemptRates.attempt3).toEqual({ makes: 1, total: 2, rate: 50 });

    expect(rates.totalCJAttempts).toBe(6);
    expect(rates.cjMakeRate).toBeCloseTo(50);
    expect(rates.cjAttemptRates.attempt1).toEqual({ makes: 2, total: 2, rate: 100 });
    expect(rates.cjAttemptRates.attempt2).toEqual({ makes: 1, total: 2, rate: 50 });
    expect(rates.cjAttemptRates.attempt3).toEqual({ makes: 0, total: 2, rate: 0 });
  });

  it('leaves untaken attempts out of every denominator', () => {
    const rates = calculateAthleteMakeRates([
      row({
        snatch1: 100,
        snatch2: 0,
        snatch3: undefined as unknown as null,
        cj1: 120,
        cj2: null,
      }),
    ]);

    expect(rates.totalSnatchAttempts).toBe(1);
    expect(rates.snatchMakeRate).toBe(100);
    expect(rates.snatchAttemptRates.attempt2).toEqual({ makes: 0, total: 0, rate: null });
    expect(rates.snatchAttemptRates.attempt3).toEqual({ makes: 0, total: 0, rate: null });
    expect(rates.totalCJAttempts).toBe(1);
    expect(rates.cjMakeRate).toBe(100);
  });

  it('has no rate, rather than a rate of zero, for no results', () => {
    const rates = calculateAthleteMakeRates([]);

    expect(rates.snatchMakeRate).toBeNull();
    expect(rates.cjMakeRate).toBeNull();
    expect(rates.totalSnatchAttempts).toBe(0);
    expect(rates.cjAttemptRates.attempt1).toEqual({ makes: 0, total: 0, rate: null });
  });
});

it('does not merge namesakes, distinct attempts or later editions with the same totals', () => {
  const first = row({ snatch1: 90, cj1: 100, total: 190, lifter_id: 'a' });
  const rates = calculateAthleteMakeRates([
    first, { ...first, age: 'Junior' }, { ...first, lifter_id: 'b' },
    { ...first, snatch2: -95 }, { ...first, date: '2026-03-12' },
  ]);
  expect(rates.totalSnatchAttempts).toBe(5);
  expect(rates.snatchMakeRate).toBe(80);
  expect(rates.totalCJAttempts).toBe(4);
});
