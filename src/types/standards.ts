export type StandardsGender = "men" | "women";
export type StandardsAgeGroup = "senior" | "junior" | "youth" | "u15";

export interface StandardsFilters {
  [key: string]: string;
  gender: string;
  ageGroup: string;
}

export interface StandardsData {
  [ageGroup: string]: {
    [gender: string]: {
      weightClass: string;
      a: number | null;
      b: number | null;
    }[];
  };
}

export const EMPTY_STANDARDS: StandardsData = {};
