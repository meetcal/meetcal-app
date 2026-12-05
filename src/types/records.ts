export interface WeightClassRecord {
  weightClass: string;
  snatchRecord: number | null;
  cjRecord: number | null;
  totalRecord: number | null;
}

export type AgeGroupRecords = {
  Men: WeightClassRecord[];
  Women: WeightClassRecord[];
};

export type RecordsData = {
  [ageGroup: string]: AgeGroupRecords;
};

export type Federation = string;
export type Gender = "Men" | "Women";
export type AgeGroup = string;

export interface RecordsFilters {
  [key: string]: string;
  federation: Federation;
  gender: string;
  ageGroup: AgeGroup;
}
