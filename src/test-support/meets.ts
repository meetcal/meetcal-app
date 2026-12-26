import type { Meet } from "@/data/types/meet";

export function makeMeet(name: string): Meet {
  return {
    id: name,
    name,
    venue: {
      name: `${name} venue`,
      address: { street: "1 Main", city: "Denver", state: "CO", zip: "80202" },
    },
    time: {
      timeZone: "Mountain",
      timeZoneIdentifier: "America/Denver",
      abbreviation: "MDT",
      utcOffset: -6,
    },
    dates: { start: "2026-06-20", end: "2026-06-22" },
    status: "upcoming",
  };
}

export function makeEndedMeet(name: string): Meet {
  return { ...makeMeet(name), dates: { start: "2026-05-29", end: "2026-05-31" } };
}
