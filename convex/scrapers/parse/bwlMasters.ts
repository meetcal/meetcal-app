import { isRecord } from '../../lib/json';
import { regionalTable, requireSections } from './regionalRecords';
import { mastersGroup, WCHM_AGES } from './wchMastersRecords';
import { GENDERS } from './wchRecords';
import { squash } from '../../lib/normalize';

export const BWL_MASTERS_URL =
  'https://www.britishmasterswl.com/hcgi/platform/api/collections/records/records?page=1&perPage=700&sort=id&expand=age_group&fields=sex,weight_group,record_holder_name,record_type,record_weight,Venue,adaptive,expand.age_group.age_group';

export const britishGroups = (ages: readonly string[]) => ages.flatMap((ageCategory) => GENDERS.map((gender) => ({ gender, ageCategory })));
export const MASTERS_GROUPS = britishGroups(WCHM_AGES.filter((age) => age >= 35).map((age) => `Masters ${age}`));

export function parseBritishMasters(payload: unknown) {
  if (!isRecord(payload) || payload.page !== 1 || payload.totalPages !== 1 || !Array.isArray(payload.items) || payload.totalItems !== payload.items.length)
    throw new Error('incomplete British Masters record book');
  const table = regionalTable('BWL', 'givenFirst');
  const genders = new Set<string>();
  for (const item of payload.items as unknown[]) {
    if (!isRecord(item)) throw new Error('unreadable British Masters row');
    if (item.adaptive === 'Yes') continue;
    if (item.adaptive !== 'No' || typeof item.record_weight !== 'number' || typeof item.record_holder_name !== 'string')
      throw new Error('unexpected British Masters record fields');
    if (item.record_weight === 0 && /Qualification Standards/i.test(item.record_holder_name)) continue;
    const expanded = isRecord(item.expand) && item.expand.age_group;
    const group = isRecord(expanded) && typeof expanded.age_group === 'string' && mastersGroup(expanded.age_group);
    if (
      !group ||
      group.ageCategory === 'Masters 30' ||
      (group.gender === 'Men' ? 'Male' : 'Female') !== item.sex ||
      typeof item.weight_group !== 'string' ||
      typeof item.record_type !== 'string' ||
      !squash(item.record_holder_name) ||
      !Number.isInteger(item.record_weight) ||
      item.record_weight <= 0 ||
      typeof item.Venue !== 'string'
    )
      throw new Error('unrecognized British Masters record');
    table.add({
      ...group,
      weightClass: item.weight_group,
      lift: item.record_type,
      name: item.record_holder_name,
      value: item.record_weight,
      location: item.Venue,
    });
    genders.add(group.gender);
  }
  requireSections(genders, GENDERS, 'British Masters');
  return table.records().map(({ wso: _nation, weightClass, ...row }) => ({ ...row, weightClass: `${weightClass}kg` }));
}
