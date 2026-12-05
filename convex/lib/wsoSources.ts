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

export const isMaintainedWso = (wso: string) => MAINTAINED.has(wso);
