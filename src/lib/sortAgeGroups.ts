const AGE_GROUP_ORDER = [
  "u11",
  "u13",
  "u15",
  "u17",
  "youth",
  "collegiate",
  "junior",
  "university",
  "u23",
  "u25",
  "senior",
];

export function sortAgeGroups(ageGroups: readonly string[]): string[] {
  return [...ageGroups].sort((a, b) => {
    const aLower = a.toLowerCase();
    const bLower = b.toLowerCase();
    const aIdx = AGE_GROUP_ORDER.indexOf(aLower);
    const bIdx = AGE_GROUP_ORDER.indexOf(bLower);

    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
    if (aIdx !== -1) return -1;
    if (bIdx !== -1) return 1;

    const mastersA = aLower.startsWith("masters");
    const mastersB = bLower.startsWith("masters");

    if (mastersA && mastersB) {
      const matchA = aLower.match(/\d+/);
      const matchB = bLower.match(/\d+/);
      const numA = matchA ? parseInt(matchA[0], 10) : NaN;
      const numB = matchB ? parseInt(matchB[0], 10) : NaN;
      if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
        return numA - numB;
      }
      return a.localeCompare(b, undefined, { sensitivity: "base" });
    }
    if (mastersA) return 1;
    if (mastersB) return -1;

    return a.localeCompare(b, undefined, { sensitivity: "base" });
  });
}

const NUMBERED_UNDER_GROUP = /^u\d/i;

export function formatAgeGroupLabel(ageGroup: string | undefined): string {
  if (!ageGroup) return "";
  if (NUMBERED_UNDER_GROUP.test(ageGroup)) return ageGroup.toUpperCase();
  return ageGroup.charAt(0).toUpperCase() + ageGroup.slice(1);
}
