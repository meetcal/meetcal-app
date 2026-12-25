import { type Fields, isFields, wireAnswer, wireRow } from "./wire";

const RECORDED_RANGE = { startDate: "2026-01-01", endDate: "2026-12-31" };

export const meetRow = (name: string, overrides: Fields = {}) => wireRow("meets:completed", { name, ...overrides });

export const scheduleRow = (meet: unknown, overrides: Fields = {}) => wireRow("meets:schedule", { meet, ...overrides });

export const entrantRow = (meet: string, name: string, overrides: Fields = {}) =>
  wireRow("meets:athletes", { meet, name, ...overrides });

export const resultRow = (name: string, meet: string, overrides: Fields = {}) =>
  wireRow("results:byMeet", { name, meet, ...overrides });

const search = (query: string, overrides: Fields) => wireRow("results:search", overrides, "", { query, ...RECORDED_RANGE });

export const nameSuggestions = (suggestions: string[]) =>
  search("Avery Fixture", { matched_name: null, suggestions, results: [], choice: null });

export const resultsOf = (name: string, results: Fields[]) =>
  search("Avery Fixture", { matched_name: name, results, choice: { kind: "athlete", name } });

export const resultsOfSeveral = (names: string[], results: Fields[]) =>
  search("Fixture", { suggestions: names, results, choice: { kind: "ambiguous", names, truncated: false } });

export const noResults = (suggestions: string[] = []) =>
  search("Avery Fixture", { matched_name: null, suggestions, results: [], choice: { kind: "none" } });

export const wrappedOf = (name: string, stats: Fields = {}) =>
  wireRow("results:wrapped", { name, stats: wireRow("results:wrapped", stats, "stats") });

export const wrappedChoice = (names: string[], truncated = false) => ({ kind: "ambiguous", names, truncated });

export const clubMeets = (...meets: Fields[]) =>
  wireRow("reference:clubMeets", { meets: meets.map((meet) => wireRow("reference:clubMeets", meet, "meets")) });

export const recordRow = (overrides: Fields = {}) => wireRow("reference:records", overrides);

export function eliteLists(rankings: Fields): Fields {
  const answer = wireAnswer("results:wsoElite");
  if (!isFields(answer) || !isFields(answer.rankings)) throw new Error("results:wsoElite has no recorded rankings");
  const empty = Object.fromEntries(
    Object.entries(answer.rankings).map(([group, scores]) => [
      group,
      Object.fromEntries(Object.keys(isFields(scores) ? scores : {}).map((score) => [score, { men: [], women: [] }])),
    ]),
  );
  const filled = Object.entries(rankings).map(([group, scores]) => [group, { ...empty[group], ...(isFields(scores) ? scores : {}) }]);
  return { ...answer, rankings: { ...empty, ...Object.fromEntries(filled) } };
}
