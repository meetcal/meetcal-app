export type OwnedName = {
  kind: 'import' | 'member' | 'literal' | 'declaration';
  names: string[];
  source?: string;
  in: string;
  owners: string[];
  instead: string;
};
export declare const meta: { name: 'meetcal-owners' };
export declare const rules: Record<string, unknown>;
export declare const ONE_OWNER_RULE: 'meetcal-owners/one-owner';
export declare const OWNED_NAMES: OwnedName[];
