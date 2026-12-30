import { Platform } from 'react-native';
import {
  detectStore,
  getAppleDeclaredAgeRangeStatus,
  getGooglePlayAgeRangeStatus,
  isEligibleForAppleAgeRange,
  isGooglePlayAgeSharingMandatory,
  setAgeRangeThresholds,
} from 'react-native-play-age-range-declaration';

import { ageAsked, ageMustBeAsked } from '@/lib/age-signal';
import { promised } from '@/test-support/promising';

jest.mock('react-native-play-age-range-declaration', () => ({
  AppStore: { UNKNOWN: 0, GOOGLE_PLAY: 1, SAMSUNG_GALAXY_STORE: 2 },
  PlayAgeSignalsAccessStatus: { SHARED: 1, NOT_SHARED: 2, VERIFICATION_REQUIRED: 3 },
  detectStore: jest.fn(() => 1),
  getAppleDeclaredAgeRangeStatus: jest.fn(),
  getGooglePlayAgeRangeStatus: jest.fn(),
  isEligibleForAppleAgeRange: jest.fn(),
  isGooglePlayAgeSharingMandatory: jest.fn(),
  setAgeRangeThresholds: jest.fn(),
}));
const ACCESS = { SHARED: 1, NOT_SHARED: 2, VERIFICATION_REQUIRED: 3 };

const apple = (answer: object) => jest.mocked(getAppleDeclaredAgeRangeStatus).mockResolvedValue(answer as never);
const google = (raw: object) => jest.mocked(getGooglePlayAgeRangeStatus).mockResolvedValue({ raw } as never);

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe('on an iPhone', () => {
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', 'ios'));

  it.each([true, false])('asks only where Apple says the law applies: %s', async (eligible) => {
    jest.mocked(isEligibleForAppleAgeRange).mockResolvedValue(eligible);
    await expect(promised(ageMustBeAsked)).resolves.toBe(eligible);
    expect(getAppleDeclaredAgeRangeStatus).not.toHaveBeenCalled();
  });

  it('asks for the ranges the law names and reads the answer', async () => {
    apple({ isEligible: true, status: 'sharing', lowerBound: 13, upperBound: 15 });
    await expect(promised(ageAsked)).resolves.toBe('13to17');
    expect(setAgeRangeThresholds).toHaveBeenCalledWith([13, 16, 18]);
  });

  it.each([{ status: 'declined' }, { error: 'notAvailable' }])('has no age group after %j', async (answer) => {
    apple(answer);
    await expect(promised(ageAsked)).resolves.toBeNull();
  });

  it('fails on any other error, so the next launch asks again', async () => {
    apple({ error: 'invalidRequest' });
    await expect(promised(ageAsked)).rejects.toThrow('invalidRequest');
  });
});

describe('on Android', () => {
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', 'android'));

  it('asks only where Google Play says sharing is mandatory, and never in another store', async () => {
    jest.mocked(isGooglePlayAgeSharingMandatory).mockResolvedValue(true);
    await expect(promised(ageMustBeAsked)).resolves.toBe(true);
    jest.mocked(isGooglePlayAgeSharingMandatory).mockResolvedValue(false);
    await expect(promised(ageMustBeAsked)).resolves.toBe(false);
    jest.mocked(isGooglePlayAgeSharingMandatory).mockClear();
    jest.mocked(detectStore).mockReturnValueOnce(2 as never);
    await expect(promised(ageMustBeAsked)).resolves.toBe(false);
    expect(isGooglePlayAgeSharingMandatory).not.toHaveBeenCalled();
  });

  it.each([
    [{ accessStatus: ACCESS.SHARED, ageLower: 0, ageUpper: 12 }, 'under13'],
    [{ accessStatus: ACCESS.SHARED, ageLower: 18 }, 'adult'],
    [{ accessStatus: ACCESS.NOT_SHARED }, null],
  ])('reads %j as %s', async (raw, group) => {
    google(raw);
    await expect(promised(ageAsked)).resolves.toBe(group);
  });

  it.each([{ accessStatus: ACCESS.VERIFICATION_REQUIRED }, { error: 'NETWORK_ERROR' }])('fails on %j, so the next launch asks again', async (raw) => {
    google(raw);
    await expect(promised(ageAsked)).rejects.toThrow('Google Play gave no age range');
  });
});
