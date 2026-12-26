import type { Doc } from '../_generated/dataModel';
import { genderNamedByWords, type Gender } from './gender';
import { unambiguousProvince } from './history';
import { itemAt } from './json';
import type { LifterCard } from './lifterHistory';
import { newestSpelling } from './nameSpelling';
import { compareNewestFirst, isDatedResult, toApiLiftingResult, type ApiLiftingResult } from './results';
import { AGE_RANGE } from './roster';
import { RESULT_COLUMNS } from './shrinkGuard';
import { sha256Hex } from './tokens';
import { WCH_FEDERATION, WCH_ID_PREFIX } from './wch';

type Row = Doc<'lifting_results'>;
type Group = { gender: Gender; rows: Row[] };

function evidence(row: Row) {
  const born = row.wchBirthYear;
  if (!born || row.wchAffiliationConflict || !Number.isInteger(born) || !isDatedResult(row.date)) return null;
  const age = Number(row.date.slice(0, 4)) - born;
  if (age < AGE_RANGE.min || age > AGE_RANGE.max) return null;
  const gender = genderNamedByWords(row.age?.toLowerCase() ?? '', 'division');
  if (!gender) return null;
  return { key: JSON.stringify([row.nameKey, born, gender]), gender };
}

function conflictingPerformances(rows: readonly Row[]) {
  const byEvent = new Map<string, Row>();
  for (const row of rows) {
    const previous = byEvent.get(row.eventId);
    if (previous && (row.wchProvince !== previous.wchProvince || RESULT_COLUMNS.some((column) => row[column] !== previous[column]))) return true;
    byEvent.set(row.eventId, row);
  }
  return false;
}

function canadianCard(id: string, gender: Gender, rows: Row[]): LifterCard {
  const latest = itemAt(rows, 0);
  const province = unambiguousProvince(rows);
  const meet = latest.meet.slice(0, 94).trim();
  const total = latest.total ? `${latest.total} kg` : '';
  return {
    id,
    name: newestSpelling(rows) ?? latest.name,
    label: ['Canada', province, gender, latest.date, meet, total].filter(Boolean).join(' · '),
    birth_year: null,
    gender,
    club: null,
    wso: province ?? null,
  };
}

export async function canadianLifters(rows: readonly Row[]) {
  const groups = new Map<string, Group>();
  const canadian = rows.filter((row) => row.federation === WCH_FEDERATION).sort(compareNewestFirst);
  for (const row of canadian) {
    const match = evidence(row);
    if (!match) continue;
    const group = groups.get(match.key) ?? { gender: match.gender, rows: [] };
    group.rows.push(row);
    groups.set(match.key, group);
  }
  const cards = new Map<string, LifterCard>();
  const ids = new Map<string, string>();
  for (const [key, group] of groups) {
    if (conflictingPerformances(group.rows)) continue;
    const anchor = group.rows.reduce((first, next) =>
      next._creationTime < first._creationTime || (next._creationTime === first._creationTime && next._id < first._id) ? next : first,
    );
    const id = WCH_ID_PREFIX + (await sha256Hex(JSON.stringify([anchor._id, key]))).slice(0, 28);
    if (cards.has(id)) throw new Error('duplicate Canadian lifter identifier');
    cards.set(id, canadianCard(id, group.gender, group.rows));
    for (const row of group.rows) ids.set(row._id, id);
  }
  const otherProvince = unambiguousProvince(canadian.filter((row) => !ids.has(row._id)));
  const results = canadian.map((row): ApiLiftingResult => {
    const result = toApiLiftingResult(row);
    delete result.lifter_id;
    delete result.sole_lifter_id;
    const id = ids.get(row._id);
    if (id) result.lifter_id = id;
    const province = id ? cards.get(id)?.wso : otherProvince;
    if (province && row.wchProvince === province) result.province = province;
    return result;
  });
  return { cards, results };
}
