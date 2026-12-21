export const REFRESH_BUSY_RETRY_MS = 30 * 1000;

export const REBUILD_WAIT_MS = 60 * 1000;

export const REBUILD_STALE_MS = 15 * 60 * 1000;

export type Hint = { id: string; kind: string; key: string; seq: number; since?: string };

export const REBUILD_STAGES = ['scan', 'histories', 'prune', 'nat', 'meets', 'reference', 'sweep'] as const;

export type RebuildStage = (typeof REBUILD_STAGES)[number];

export type RebuildPosition = {
  stage: RebuildStage;
  offset: number;
  after?: string;
  cursor?: string;
  startedAt: number;
  again: boolean;
};

export type RefreshBegin = {
  rebuilding: boolean;
  rebuildHeartbeat: number | null;
  rebuildPosition: RebuildPosition | null;
  lease: number | null;
  busy: boolean;
};

export type HintPage = {
  hints: Hint[];
  overflow: boolean;
  more: boolean;
  lastRead: number | null;
};

export const HINT_DELETE_BATCH = 1000;

export const STAGE_BUDGET_MS = 3 * 60 * 1000;
