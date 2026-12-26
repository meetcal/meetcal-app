import { groupBy } from './groupBy';
import { type Credit, divisionNamesItsClass, groupKeyOf, type GroupKind, type RosterEntry } from './medals';

type ListedResult = { index: number; performance: number | undefined; person: string; row: { age?: string } };

type Credited<Result, Entry> = Credit<Entry> & { result: Result };

type Listing<Result, Entry> = { best: Result; others: Result[]; athlete: Entry; onlyCredits?: GroupKind; namesItsEntry: boolean };

const isSure = ({ onlyCredits }: Credit<unknown>) => onlyCredits === undefined;

function oneClubForEachPerformance<Result extends ListedResult, Entry extends RosterEntry>(credited: readonly Credited<Result, Entry>[]) {
  const performanceInWso = ({ result, athlete }: Credited<Result, Entry>) => JSON.stringify([result.performance, groupKeyOf(athlete, 'wso')]);
  const clubs = new Map<string, string>();
  for (const credit of [...credited.filter(({ result }) => divisionNamesItsClass(result.row.age)), ...credited]) {
    const performance = performanceInWso(credit);
    if (!clubs.has(performance)) clubs.set(performance, groupKeyOf(credit.athlete, 'club'));
  }
  return (credit: Credited<Result, Entry>) => clubs.get(performanceInWso(credit));
}

export function statsListings<Result extends ListedResult, Entry extends RosterEntry>(
  credited: readonly Credited<Result, Entry>[],
  bestOf: (results: readonly Result[]) => Result,
): Listing<Result, Entry>[] {
  const creditedTo = (kind: GroupKind) => credited.filter(({ onlyCredits }) => (onlyCredits ?? kind) === kind);
  const inWsos = creditedTo('wso');
  const clubInWso = oneClubForEachPerformance(inWsos);
  const inEachClub = groupBy(creditedTo('club'), ({ result, athlete }) => JSON.stringify([result.person, groupKeyOf(athlete, 'club')]));
  const inEachWso = groupBy(inWsos, (credit) => JSON.stringify([credit.result.person, groupKeyOf(credit.athlete, 'wso'), clubInWso(credit)]));

  const listed = ([kind, groups]: [GroupKind, typeof inEachClub]) =>
    [...groups.values()].flatMap((credits) => {
      const results = [...new Set(credits.map(({ result }) => result))];
      const best = bestOf(results);
      const ofBest = credits.filter(({ result }) => result === best);
      const credit = ofBest.find(isSure) ?? credits.find(isSure) ?? ofBest[0];
      if (!credit) return [];
      const { athlete } = credit;
      const sameInBoth = JSON.stringify([groupKeyOf(athlete, 'club'), groupKeyOf(athlete, 'wso'), ...results.map(({ index }) => index)]);
      return [{ kind, sameInBoth, best, others: results.filter((result) => result !== best), athlete, namesItsEntry: isSure(credit) }];
    });
  const listings = [...listed(['club', inEachClub]), ...listed(['wso', inEachWso])];
  return [...groupBy(listings, ({ sameInBoth }) => sameInBoth).values()].flatMap(([first, ...others]) => {
    if (!first) return [];
    const { kind, best, others: rest, athlete, namesItsEntry } = first;
    return [{ best, others: rest, athlete, namesItsEntry, ...(others.length === 0 ? { onlyCredits: kind } : {}) }];
  });
}
