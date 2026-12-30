import { ageGroupOf, youngerOf } from '@/lib/age-group';

it.each([
  [{ from: null, to: 12 }, 'under13'],
  [{ from: 0, to: 13 }, 'under13'],
  [{ from: undefined, to: 13 }, 'under13'],
  [{ from: 13, to: 15 }, '13to17'],
  [{ from: 13, to: 16 }, '13to17'],
  [{ from: 16, to: 18 }, '13to17'],
  [{ from: null, to: 17 }, '13to17'],
  [{ from: 18, to: null }, 'adult'],
  [{ from: 21, to: undefined }, 'adult'],
  [{ from: null, to: undefined }, null],
])('reads the range %j as %s', (range, group) => {
  expect(ageGroupOf(range)).toBe(group);
});

it.each([
  ['adult', '13to17', '13to17'],
  ['13to17', 'under13', 'under13'],
  ['under13', null, 'under13'],
  ['adult', null, 'adult'],
  [null, '13to17', '13to17'],
  [null, null, null],
] as const)('takes the younger of a device that says %s and an account that says %s', (device, account, group) => {
  expect(youngerOf(device, account)).toBe(group);
});
