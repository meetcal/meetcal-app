import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { minorAgeGroup } from './lib/ageGroups';
import { baseVersionValidator, builderEditValidator, builderOptionsValidator, scheduleBaseValidator } from './lib/scheduleBuilderOptions';

export const recordHolder = v.object({
  name: v.string(),
  date: v.optional(v.string()),
  location: v.optional(v.string()),
});

const holders = {
  snatchBy: v.optional(recordHolder),
  cjBy: v.optional(recordHolder),
  totalBy: v.optional(recordHolder),
};

const meetStatus = v.union(v.literal('upcoming'), v.literal('ongoing'), v.literal('completed'));

export const athletesFields = {
    memberId: v.string(),
    name: v.string(),
    age: v.number(),
    club: v.string(),
    wso: v.optional(v.string()),
    gender: v.string(),
    weightClass: v.string(),
    entryTotal: v.number(),
    sessionNumber: v.optional(v.number()),
    sessionPlatform: v.optional(v.string()),
    meet: v.string(),
    adaptive: v.boolean(),
};

export const intlRankingsFields = {
    legacyId: v.optional(v.number()),
    meet: v.optional(v.string()),
    ranking: v.optional(v.number()),
    name: v.optional(v.string()),
    weightClass: v.optional(v.string()),
    total: v.optional(v.number()),
    percentA: v.optional(v.number()),
    gender: v.optional(v.string()),
    ageCategory: v.optional(v.string()),
};

export const liftingResultsFields = {
    wchProvince: v.optional(v.string()),
    wchBirthYear: v.optional(v.number()),
    wchAffiliationConflict: v.optional(v.literal(true)),
    legacyId: v.optional(v.number()),
    eventId: v.string(),
    meet: v.string(),
    date: v.string(),
    name: v.string(),
    nameKey: v.optional(v.string()),
    age: v.optional(v.string()),
    bodyWeight: v.optional(v.number()),
    snatch1: v.optional(v.number()),
    snatch2: v.optional(v.number()),
    snatch3: v.optional(v.number()),
    snatchBest: v.optional(v.number()),
    cj1: v.optional(v.number()),
    cj2: v.optional(v.number()),
    cj3: v.optional(v.number()),
    cjBest: v.optional(v.number()),
    total: v.optional(v.number()),
    adaptive: v.boolean(),
    federation: v.optional(v.string()),
};

export const withheldResultFields = {
    nameKey: v.string(),
    eventId: v.optional(v.string()),
    row: v.optional(v.object(liftingResultsFields)),
    judged: v.optional(v.string()),
    heldAt: v.number(),
};

export const wchResultFileStatus = v.union(v.literal('stored'), v.literal('empty'), v.literal('mirror'), v.literal('failed'), v.literal('unreadable'));

export const wchResultFileFields = {
    url: v.string(),
    source: v.string(),
    status: wchResultFileStatus,
    eventId: v.union(v.string(), v.null()),
    meet: v.union(v.string(), v.null()),
    date: v.union(v.string(), v.null()),
    contentHash: v.union(v.string(), v.null()),
    results: v.array(v.object({ name: v.string(), age: v.string() })),
    final: v.optional(v.literal(true)),
    attempts: v.number(),
    error: v.optional(v.string()),
    firstSeenAt: v.number(),
    checkedAt: v.number(),
};

export const lifterMatch = v.union(v.literal('history'), v.literal('fit'), v.literal('manual'));

export const lifterLinkFields = {
    identityConflict: v.optional(v.union(v.literal('collision'), v.literal('unmatched'), v.literal('reopened'), v.literal('waiting'))),
    lifterId: v.optional(v.string()),
    lifterMatch: v.optional(lifterMatch),
    handMatched: v.optional(v.boolean()),
    nameShared: v.optional(v.boolean()),
    soleLifterId: v.optional(v.string()),
};

export const liftersFields = {
    athleteId: v.string(),
    name: v.string(),
    nameKey: v.string(),
    gender: v.optional(v.string()),
    birthYear: v.optional(v.number()),
    club: v.optional(v.string()),
    clubSeenAt: v.optional(v.string()),
    wso: v.optional(v.string()),
    wsoSeenAt: v.optional(v.string()),
    seenAt: v.string(),
};

export const meetsFields = {
    name: v.string(),
    venueName: v.string(),
    venueStreet: v.string(),
    venueCity: v.string(),
    venueState: v.string(),
    venueZip: v.string(),
    venueMapPdfUrl: v.optional(v.string()),
    venueMapAppleUrl: v.optional(v.string()),
    timeZone: v.string(),
    timeZoneLocked: v.optional(v.boolean()),
    startDate: v.string(),
    endDate: v.string(),
    status: meetStatus,
    federation: v.optional(v.string()),
    sourceName: v.optional(v.string()),
    sourceId: v.optional(v.string()),
    updatedAt: v.number(),
};

export const qualifyingTotalsFields = {
    federation: v.optional(v.string()),
    eventName: v.string(),
    gender: v.string(),
    ageCategory: v.string(),
    weightClass: v.string(),
    qualifyingTotal: v.number(),
    invitationTotal: v.optional(v.number()),
};

export const recordsFields = {
    recordType: v.string(),
    ageCategory: v.string(),
    gender: v.string(),
    weightClass: v.string(),
    snatchRecord: v.optional(v.number()),
    cjRecord: v.optional(v.number()),
    totalRecord: v.optional(v.number()),
    ...holders,
};

export const sessionScheduleFields = {
    date: v.string(),
    sessionId: v.number(),
    startTime: v.string(),
    weighInTime: v.string(),
    platform: v.string(),
    weightClass: v.string(),
    meet: v.string(),
};

export const standardsFields = {
    federation: v.optional(v.string()),
    ageCategory: v.string(),
    gender: v.string(),
    weightClass: v.string(),
    standardA: v.number(),
    standardB: v.optional(v.number()),
};

export const wsoRecordsFields = {
    wso: v.string(),
    ageCategory: v.string(),
    gender: v.string(),
    weightClass: v.string(),
    snatchRecord: v.optional(v.number()),
    cjRecord: v.optional(v.number()),
    totalRecord: v.optional(v.number()),
    ...holders,
};

export const suppressedAthleteFields = {
    nameKeys: v.array(v.string()),
    memberIds: v.array(v.string()),
    athleteIds: v.array(v.string()),
    otherAthleteIds: v.array(v.string()),
    gender: v.optional(v.string()),
    birthYear: v.optional(v.number()),
};

export const sport80EntrantFields = {
    meet: v.string(),
    memberId: v.string(),
    name: v.string(),
    age: v.number(),
    club: v.string(),
    gender: v.string(),
    weightClass: v.string(),
    entryTotal: v.number(),
    wso: v.optional(v.string()),
};

export const apiTokenFields = {
    tokenId: v.string(),
    userId: v.string(),
    client: v.union(v.literal('cli'), v.literal('siri')),
    createdAt: v.number(),
    expiresAt: v.number(),
};

export const sourceVersions = v.array(v.object({ table: v.string(), version: v.number() }));

export default defineSchema({
  athletes: defineTable(athletesFields)
    .index('by_meet', ['meet'])
    .index('by_meet_and_session', ['meet', 'sessionNumber', 'sessionPlatform'])
    .index('by_memberId', ['memberId'])
    .index('by_memberId_and_wso', ['memberId', 'wso'])
    .index('by_club', ['club'])
    .index('by_club_and_meet', ['club', 'meet'])
    .index('by_wso', ['wso']),

  intl_rankings: defineTable(intlRankingsFields).index('by_gender_age', ['gender', 'ageCategory']),

  lifting_results: defineTable({ ...liftingResultsFields, ...lifterLinkFields })
    .index('by_meet', ['meet'])
    .index('by_meet_and_federation', ['meet', 'federation'])
    .index('by_date', ['date'])
    .index('by_event_and_name', ['eventId', 'name'])
    .index('by_federation_age_and_date', ['federation', 'age', 'date'])
    .index('by_adaptive_and_date', ['adaptive', 'date'])
    .index('by_nameKey_and_date', ['nameKey', 'date'])
    .index('by_identityConflict', ['identityConflict']),

  lifters: defineTable(liftersFields).index('by_athleteId', ['athleteId']).index('by_nameKey', ['nameKey']),

  lifter_memberships: defineTable({ membership: v.string(), athleteId: v.string() })
    .index('by_membership', ['membership'])
    .index('by_athleteId', ['athleteId']),

  lifter_relinks: defineTable({ nameKey: v.string() }).index('by_nameKey', ['nameKey']),

  lifter_names: defineTable({ nameKey: v.string(), athleteId: v.string() })
    .index('by_nameKey_and_athleteId', ['nameKey', 'athleteId'])
    .index('by_athleteId', ['athleteId']),

  lifter_sync: defineTable({ completeRunStartedAt: v.number() }),

  meets: defineTable(meetsFields)
    .index('by_status_and_start_date', ['status', 'startDate'])
    .index('by_name', ['name'])
    .index('by_end_date', ['endDate'])
    .index('by_source_id', ['sourceId']),

  qualifying_totals: defineTable(qualifyingTotalsFields).index('by_event', ['eventName']),

  records: defineTable(recordsFields)
    .index('by_record_type', ['recordType'])
    .index('by_type_age_gender', ['recordType', 'ageCategory', 'gender']),

  saved_sessions: defineTable({
    sessionId: v.string(),
    userId: v.string(),
    meet: v.string(),
    sessionNumber: v.number(),
    platform: v.string(),
    weightClass: v.optional(v.string()),
    startTime: v.optional(v.string()),
    notes: v.optional(v.string()),
    athleteNames: v.optional(v.array(v.string())),
    date: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_sessionId_and_userId', ['sessionId', 'userId'])
    .index('by_meet', ['meet']),

  saved_session_revisions: defineTable({
    userId: v.string(),
    sessionId: v.string(),
    device: v.string(),
    rev: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId_and_sessionId_and_device', ['userId', 'sessionId', 'device'])
    .index('by_userId_and_device_and_rev', ['userId', 'device', 'rev']),

  saved_session_resets: defineTable({
    userId: v.string(),
    device: v.string(),
    meet: v.union(v.string(), v.null()),
    rev: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId_and_device_and_meet', ['userId', 'device', 'meet'])
    .index('by_userId_and_device_and_rev', ['userId', 'device', 'rev']),

  meet_result_titles: defineTable({ meet: v.string(), title: v.string() })
    .index('by_meet', ['meet'])
    .index('by_title', ['title']),

  session_schedule: defineTable(sessionScheduleFields).index('by_meet', ['meet']),

  standards: defineTable(standardsFields).index('by_age_gender', ['ageCategory', 'gender']).index('by_federation', ['federation']),

  wso_records: defineTable(wsoRecordsFields).index('by_wso', ['wso']),

  deleted_users: defineTable({ userId: v.string(), deletedAt: v.number() }).index('by_userId', ['userId']),

  meet_submissions: defineTable({
    userId: v.string(),
    contactEmail: v.optional(v.string()),
    meetName: v.string(),
    startDate: v.string(),
    endDate: v.optional(v.string()),
    createdAt: v.number(),
    emailedAt: v.optional(v.number()),
  })
    .index('by_userId_and_createdAt', ['userId', 'createdAt'])
    .index('by_createdAt', ['createdAt']),

  meet_submission_files: defineTable({
    submissionId: v.id('meet_submissions'),
    storageId: v.id('_storage'),
    name: v.string(),
    size: v.number(),
  })
    .index('by_submissionId', ['submissionId'])
    .index('by_storageId', ['storageId']),

  meet_submission_upload_urls: defineTable({ userId: v.string(), createdAt: v.number() })
    .index('by_userId_and_createdAt', ['userId', 'createdAt'])
    .index('by_createdAt', ['createdAt']),

  schedule_drafts: defineTable(v.union(
    v.object({
      userId: v.string(),
      meet: v.string(),
      options: builderOptionsValidator,
      edits: v.array(builderEditValidator),
      base: v.optional(scheduleBaseValidator),
      baseVersion: v.optional(baseVersionValidator),
      updatedAt: v.number(),
      revisionChecked: v.optional(v.boolean()),
    }),
    v.object({ userId: v.string(), meet: v.string(), deletedAt: v.number(), revisionChecked: v.optional(v.boolean()) }),
  ))
    .index('by_meet', ['meet'])
    .index('by_userId_and_meet', ['userId', 'meet'])
    .index('by_userId_and_updatedAt', ['userId', 'updatedAt']),

  schedule_publications: defineTable({
    meet: v.string(),
    userId: v.string(),
    previewHash: v.optional(v.string()),
    revisionChecked: v.optional(v.boolean()),
    contactEmail: v.optional(v.string()),
    options: builderOptionsValidator,
    edits: v.array(builderEditValidator),
    base: v.optional(scheduleBaseValidator),
    baseVersion: v.optional(baseVersionValidator),
    added: v.optional(v.array(v.string())),
    removed: v.optional(v.array(v.string())),
    status: v.union(v.literal('pending'), v.literal('live'), v.literal('approved'), v.literal('rejected'), v.literal('superseded'), v.literal('expired')),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    emailedAt: v.optional(v.number()),
    reviewTokenHash: v.optional(v.string()),
    reviewTokenExpiresAt: v.optional(v.number()),
  })
    .index('by_meet_and_createdAt', ['meet', 'createdAt'])
    .index('by_userId_and_meet_and_createdAt', ['userId', 'meet', 'createdAt'])
    .index('by_userId_and_createdAt', ['userId', 'createdAt'])
    .index('by_status_and_createdAt', ['status', 'createdAt']),

  meet_organizers: defineTable({ meet: v.string(), userId: v.string(), approvedAt: v.number() })
    .index('by_meet_and_userId', ['meet', 'userId'])
    .index('by_userId', ['userId']),

  schedule_builder_loads: defineTable({ eventId: v.string(), meet: v.string(), loadedAt: v.number(), userId: v.optional(v.string()) })
    .index('by_meet', ['meet'])
    .index('by_eventId_and_loadedAt', ['eventId', 'loadedAt'])
    .index('by_loadedAt', ['loadedAt'])
    .index('by_userId_and_loadedAt', ['userId', 'loadedAt']),

  schedule_builder_searches: defineTable({ searchedAt: v.number(), userId: v.optional(v.string()) })
    .index('by_searchedAt', ['searchedAt'])
    .index('by_userId_and_searchedAt', ['userId', 'searchedAt']),

  sport80_entrants: defineTable(sport80EntrantFields).index('by_meet', ['meet']),

  sport80_entrant_checks: defineTable({ meet: v.string(), checkedAt: v.number(), count: v.number() }).index('by_meet', ['meet']),

  schedule_revisions: defineTable({
    meet: v.string(),
    revision: v.number(),
    options: v.optional(builderOptionsValidator),
    edits: v.optional(v.array(builderEditValidator)),
    base: v.optional(scheduleBaseValidator),
    baseVersion: v.optional(baseVersionValidator),
  }).index('by_meet', ['meet']),

  entitlements: defineTable({
    userId: v.string(),
    active: v.boolean(),
    expiresAt: v.union(v.number(), v.null()),
    productId: v.union(v.string(), v.null()),
  }).index('by_userId', ['userId']),

  entitlement_syncs: defineTable({
    userId: v.string(),
    syncedAt: v.number(),
    refreshRequestedAt: v.optional(v.number()),
    lastClaimedAt: v.optional(v.number()),
    syncedClaim: v.optional(v.number()),
    verification: v.optional(v.union(v.literal('pending'), v.literal('failed'))),
  }).index('by_userId', ['userId']),

  access_passes: defineTable({
    current: v.string(),
    previous: v.union(v.string(), v.null()),
    rotatedAt: v.number(),
  }),

  connector_clients: defineTable({
    name: v.string(), redirects: v.array(v.string()), expiresAt: v.number(),
  }).index('by_expiry', ['expiresAt']),
  connector_grants: defineTable({
    key: v.string(), clientId: v.string(), name: v.string(), redirect: v.string(), state: v.string(),
    challenge: v.string(), expiresAt: v.number(), userId: v.optional(v.string()),
    stage: v.union(v.literal('pending'), v.literal('code'), v.literal('active')),
  }).index('by_key', ['key']).index('by_userId', ['userId', 'expiresAt']).index('by_expiry', ['expiresAt'])
    .index('by_clientId', ['clientId']),
  device_logins: defineTable({
    deviceCodeHash: v.string(),
    userCode: v.string(),
    deviceName: v.string(),
    status: v.union(v.literal('pending'), v.literal('approved'), v.literal('collected'), v.literal('denied')),
    approvedBy: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
    lastPolledAt: v.optional(v.number()),
  })
    .index('by_deviceCodeHash', ['deviceCodeHash'])
    .index('by_userCode', ['userCode'])
    .index('by_expiresAt', ['expiresAt'])
    .index('by_approvedBy', ['approvedBy']),

  api_tokens: defineTable(apiTokenFields)
    .index('by_tokenId', ['tokenId'])
    .index('by_userId', ['userId']),

  user_preferences: defineTable({
    userId: v.string(),
    autoUnsaveStartedSessions: v.boolean(),
    updatedAt: v.number(),
  }).index('by_userId', ['userId']),

  policy_acceptances: defineTable({
    userId: v.string(),
    acceptedAt: v.number(),
    recordedAt: v.number(),
    termsVersion: v.string(),
    privacyVersion: v.string(),
  }).index('by_userId_and_versions', ['userId', 'termsVersion', 'privacyVersion']),

  age_groups: defineTable({
    userId: v.string(),
    group: minorAgeGroup,
  }).index('by_userId', ['userId']),

  views: defineTable({
    key: v.string(),
    etag: v.string(),
    chunk_count: v.number(),
    built_at: v.number(),
    sources: v.optional(sourceVersions),
    meta: v.optional(v.string()),
  }).index('by_key', ['key']),

  cron_status: defineTable({
    job: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    status: v.union(v.literal('running'), v.literal('ok'), v.literal('error')),
    error: v.optional(v.string()),
    alerting: v.optional(v.union(v.literal('failed'), v.literal('missed'), v.literal('stuck'))),
    unsent: v.optional(v.array(v.object({ kind: v.string(), detail: v.string() }))),
    failedSources: v.optional(v.array(v.string())),
  }).index('by_job', ['job']),

  watched_pages: defineTable({
    url: v.string(),
    text: v.string(),
    previousText: v.optional(v.string()),
    error: v.optional(v.string()),
    checkedAt: v.number(),
    changedAt: v.number(),
  }).index('by_url', ['url']),

  wch_result_files: defineTable(wchResultFileFields)
    .index('by_url', ['url'])
    .index('by_eventId', ['eventId'])
    .index('by_meet_and_date', ['meet', 'date'])
    .index('by_contentHash', ['contentHash']),

  suppressed_athletes: defineTable({
    ...suppressedAthleteFields,
    unsureAthleteIds: v.optional(v.array(v.string())),
    sweepDue: v.optional(v.literal(true)),
  }),

  withheld_results: defineTable(withheldResultFields).index('by_nameKey', ['nameKey']).index('by_eventId', ['eventId']),

  entry_targets: defineTable({
    label: v.string(),
    url: v.string(),
  }).index('by_url', ['url']),

  athlete_history: defineTable({
    nameKey: v.string(),
    json: v.string(),
  }).index('by_nameKey', ['nameKey']),

  search_shard_pending: defineTable({
    name: v.string(),
    present: v.boolean(),
  }).index('by_name', ['name']),

  athlete_summary: defineTable({
    nameKey: v.string(),
    latest: v.string(),
    marks: v.string(),
    sharedName: v.optional(v.boolean()),
  }).index('by_nameKey', ['nameKey']),

  data_versions: defineTable({
    table: v.string(),
    version: v.number(),
  }).index('by_table', ['table']),

  view_hints: defineTable({
    kind: v.string(),
    key: v.string(),
    seq: v.optional(v.number()),
    updatedAt: v.number(),
    since: v.optional(v.string()),
    retry: v.optional(v.boolean()),
  })
    .index('by_kind_key', ['kind', 'key'])
    .index('by_updatedAt', ['updatedAt']),

  view_state: defineTable({
    name: v.string(),
    scheduled: v.boolean(),
    baseline: sourceVersions,
    rebuilding: v.optional(v.boolean()),
    rebuildHeartbeat: v.optional(v.number()),
    rebuildRestarts: v.optional(v.number()),
    rebuildFailures: v.optional(v.number()),
    rebuildRequested: v.optional(v.boolean()),
    rebuildPosition: v.optional(
      v.object({
        stage: v.string(),
        offset: v.number(),
        after: v.optional(v.string()),
        cursor: v.optional(v.string()),
        startedAt: v.number(),
        again: v.boolean(),
      }),
    ),
    refreshLease: v.optional(v.number()),
  }).index('by_name', ['name']),

  view_chunks: defineTable({
    key: v.string(),
    index: v.number(),
    text: v.string(),
  }).index('by_key_index', ['key', 'index']),
});
