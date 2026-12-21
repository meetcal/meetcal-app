import { DEFAULT_FEDERATION, type FederationFilter } from './federations';
import { WCH_FEDERATION } from './wch';

export const MAINTAINED_WSOS: readonly string[] = [
  'Georgia',
  'Pacific Northwest',
  'California North',
  'DMV',
  'Florida',
  'Carolina',
  'New Jersey',
  'Tennessee-Kentucky',
  'Ohio',
  'Pennsylvania-West Virginia',
  'Illinois',
  'Mountain South',
  'New York',
  'New England',
  'Missouri Valley',
  'California South',
  'Minnesota-Dakotas',
  'Texas-Oklahoma',
];

const MAINTAINED = new Set(MAINTAINED_WSOS);

export const RECORD_PROVINCES = {
  BC: 'British Columbia',
  MB: 'Manitoba',
  NS: 'Nova Scotia',
  ON: 'Ontario',
  QC: 'Québec',
  SK: 'Saskatchewan',
} as const;

export const HOME_NATIONS = ['Scotland', 'Wales', 'Northern Ireland'] as const;

const provinces = new Set<string>(Object.values(RECORD_PROVINCES));
const canadianRegions = {
  ...RECORD_PROVINCES,
  AB: 'Alberta',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  PE: 'Prince Edward Island',
  YT: 'Yukon',
};
const regionKey = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const provinceNames = new Map(Object.entries(canadianRegions).flatMap(([code, name]) => [code, name].map((alias) => [regionKey(alias), name] as const)));

export const canadianRegion = (name: string) => provinceNames.get(regionKey(name));

export const isRecordProvince = (wso: string) => provinces.has(wso);
export const isInternationalRegion = (wso: string) => isRecordProvince(wso) || HOME_NATIONS.some((nation) => nation === wso);
export const isMaintainedWso = (wso: string) => MAINTAINED.has(wso) || isInternationalRegion(wso);

export function visibleRecordRegion(name: string, include: FederationFilter): string | undefined {
  if (MAINTAINED.has(name)) return include(DEFAULT_FEDERATION) ? name : undefined;
  const nation = HOME_NATIONS.find((candidate) => regionKey(candidate) === regionKey(name));
  if (nation) return include('BWL') ? nation : undefined;
  const province = include(WCH_FEDERATION) ? canadianRegion(name) : undefined;
  return province && isRecordProvince(province) ? province : undefined;
}
