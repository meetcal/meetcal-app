import { AGE_GROUPS } from "@/constants/nat-rankings";
import { ClassFamily, WEIGHT_CLASS_ERAS } from "@/constants/weight-classes";
import { Gender } from "@/types/records";

export interface WeightClassGroup {
  label: string;
  divisions: string[];
}

function mastersBand(ageGroup: string): string | null {
  const start = ageGroup.slice("Masters ".length);
  if (start === "90+") return start;
  const lower = Number(start);
  if (String(lower) !== start || lower < 35 || lower > 85 || lower % 5 !== 0) return null;
  return `${lower}-${lower + 4}`;
}

function divisionParts(
  gender: Gender,
  ageGroup: string,
): { prefix: string; family: ClassFamily } | null {
  switch (ageGroup) {
    case "U11":
      return { prefix: `${gender}'s 11 Under Age Group`, family: "under13" };
    case "U13":
      return { prefix: `${gender}'s 13 Under Age Group`, family: "under13" };
    case "U15":
      return { prefix: `${gender}'s 14-15 Age Group`, family: "14-15" };
    case "U17":
      return { prefix: `${gender}'s 16-17 Age Group`, family: "16-17" };
    case "Junior":
      return { prefix: `Junior ${gender}'s`, family: "senior" };
    case "Senior":
      return { prefix: `Open ${gender}'s`, family: "senior" };
  }
  if (ageGroup.startsWith("Masters ")) {
    const band = mastersBand(ageGroup);
    if (band) return { prefix: `${gender}'s Masters (${band})`, family: "senior" };
  }
  return null;
}

export function getWeightClassGroups(gender: Gender, ageGroup: string): WeightClassGroup[] {
  const parts = divisionParts(gender, ageGroup);
  if (!parts) return [];
  const listed = new Set<string>();
  const groups: WeightClassGroup[] = [];
  for (const era of WEIGHT_CLASS_ERAS) {
    const divisions = era.classes[parts.family][gender]
      .map((weight) => `${parts.prefix} ${weight}kg`)
      .filter((division) => !listed.has(division));
    for (const division of divisions) listed.add(division);
    if (divisions.length > 0) groups.push({ label: era.label, divisions });
  }
  return groups;
}

export function getWeightClasses(gender: Gender, ageGroup: string): string[] {
  return getWeightClassGroups(gender, ageGroup).flatMap((group) => group.divisions);
}

export function getWeightClassOptions(
  gender: Gender,
  ageGroup: string,
): { value: string; label: string; group: string }[] {
  return getWeightClassGroups(gender, ageGroup).flatMap((group) =>
    group.divisions.map((division) => ({ value: division, label: division, group: group.label })),
  );
}

export function rankingDivisionGroups(): Record<Gender, Record<string, WeightClassGroup[]>> {
  const groupsByAge = (gender: Gender): Record<string, WeightClassGroup[]> =>
    Object.fromEntries(AGE_GROUPS.map((ageGroup) => [ageGroup, getWeightClassGroups(gender, ageGroup)]));
  return { Men: groupsByAge("Men"), Women: groupsByAge("Women") };
}
