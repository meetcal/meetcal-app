type OwnedUse =
  | { kind: 'member' | 'literal' | 'declaration'; names: string[] }
  | { kind: 'import'; names: string[]; source?: string }
  | { kind: 'import'; source: string };
export type OwnedName = OwnedUse & {
  in: string;
  owners: string[];
  instead: string;
};
export declare const meta: { name: 'meetcal-owners' };
export declare const rules: Record<string, unknown>;
export declare const ONE_OWNER_RULE: 'meetcal-owners/one-owner';
export declare const OWNED_NAMES: OwnedName[];
