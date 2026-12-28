import { MISSING_REFERENCE_VALUE } from "@/lib/reference-values";

export const RED_PLATE_KG = 25;

export function plateComparison(kg: number): string {
  const plates = Math.floor(kg / RED_PLATE_KG);
  if (!plates) return "Every successful attempt adds to your tally.";
  const rest = kg % RED_PLATE_KG;
  return `That’s ${plates} red ${plates === 1 ? "plate" : "plates"}${rest ? ` plus ${rest}kg` : ""}.`;
}

export function meetCount(count: number): string {
  return `${count} ${count === 1 ? "meet" : "meets"}`;
}

export type AccuracyTier = "ELITE" | "SOLID" | "GROWING";

export function accuracyTier(makePercentage: number | null): AccuracyTier | typeof MISSING_REFERENCE_VALUE {
  if (makePercentage === null) return MISSING_REFERENCE_VALUE;
  if (makePercentage >= 80) return "ELITE";
  if (makePercentage >= 60) return "SOLID";
  return "GROWING";
}

export type AttemptIdentity = { title: string; description: string };

export function attemptIdentity(favoriteAttempt: string): AttemptIdentity {
  switch (favoriteAttempt) {
    case "1st":
      return {
        title: "THE OPENER",
        description: "You're an opener specialist.\nConfident and locked in from the start.",
      };
    case "2nd":
      return {
        title: "THE BUILDER",
        description: "The second attempt is your sweet spot.\nBuild, then strike.",
      };
    case "3rd":
      return {
        title: "THE CLOSER",
        description: "You save the best for last.\nClutch performer.",
      };
    default:
      return { title: "THE ATHLETE", description: "Every attempt counts." };
  }
}

export function easedCounterValue(progress: number, target: number, decimals: number): number {
  const eased = 1 - Math.pow(1 - progress, 3);
  const scale = Math.pow(10, decimals);
  return Math.round(eased * target * scale) / scale;
}

export function formatCounterValue(value: number, decimals: number): string {
  return decimals > 0
    ? value.toFixed(decimals)
    : value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
