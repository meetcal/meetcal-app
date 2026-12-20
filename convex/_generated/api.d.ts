/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accessPass from "../accessPass.js";
import type * as apiTokens from "../apiTokens.js";
import type * as connectors from "../connectors.js";
import type * as cronJobs from "../cronJobs.js";
import type * as cronStatus from "../cronStatus.js";
import type * as crons from "../crons.js";
import type * as deviceLogin from "../deviceLogin.js";
import type * as entitlements from "../entitlements.js";
import type * as http from "../http.js";
import type * as ingest from "../ingest.js";
import type * as ingest_hints from "../ingest/hints.js";
import type * as ingest_meets from "../ingest/meets.js";
import type * as ingest_records from "../ingest/records.js";
import type * as ingest_reference from "../ingest/reference.js";
import type * as ingest_results from "../ingest/results.js";
import type * as ingest_rosters from "../ingest/rosters.js";
import type * as ingest_shared from "../ingest/shared.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_attempts from "../lib/attempts.js";
import type * as lib_base64 from "../lib/base64.js";
import type * as lib_boundedRead from "../lib/boundedRead.js";
import type * as lib_clubStats from "../lib/clubStats.js";
import type * as lib_clubs from "../lib/clubs.js";
import type * as lib_concurrency from "../lib/concurrency.js";
import type * as lib_cronAlerts from "../lib/cronAlerts.js";
import type * as lib_cronGate from "../lib/cronGate.js";
import type * as lib_cronSchedule from "../lib/cronSchedule.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_directory from "../lib/directory.js";
import type * as lib_elite from "../lib/elite.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_etag from "../lib/etag.js";
import type * as lib_federations from "../lib/federations.js";
import type * as lib_gender from "../lib/gender.js";
import type * as lib_heartbeat from "../lib/heartbeat.js";
import type * as lib_history from "../lib/history.js";
import type * as lib_json from "../lib/json.js";
import type * as lib_jwt from "../lib/jwt.js";
import type * as lib_leaderboard from "../lib/leaderboard.js";
import type * as lib_lifterCandidates from "../lib/lifterCandidates.js";
import type * as lib_lifterHistory from "../lib/lifterHistory.js";
import type * as lib_lifterKeys from "../lib/lifterKeys.js";
import type * as lib_lifters from "../lib/lifters.js";
import type * as lib_logLines from "../lib/logLines.js";
import type * as lib_mcp from "../lib/mcp.js";
import type * as lib_meetData from "../lib/meetData.js";
import type * as lib_meetNameMatch from "../lib/meetNameMatch.js";
import type * as lib_meetStatus from "../lib/meetStatus.js";
import type * as lib_meetSubmissions from "../lib/meetSubmissions.js";
import type * as lib_meetSummary from "../lib/meetSummary.js";
import type * as lib_memberIds from "../lib/memberIds.js";
import type * as lib_nameSearch from "../lib/nameSearch.js";
import type * as lib_names from "../lib/names.js";
import type * as lib_normalize from "../lib/normalize.js";
import type * as lib_placings from "../lib/placings.js";
import type * as lib_plausible from "../lib/plausible.js";
import type * as lib_prs from "../lib/prs.js";
import type * as lib_readBudget from "../lib/readBudget.js";
import type * as lib_referenceData from "../lib/referenceData.js";
import type * as lib_referenceFilters from "../lib/referenceFilters.js";
import type * as lib_referenceViews from "../lib/referenceViews.js";
import type * as lib_resultDateBaseline from "../lib/resultDateBaseline.js";
import type * as lib_resultDateReview from "../lib/resultDateReview.js";
import type * as lib_resultDates from "../lib/resultDates.js";
import type * as lib_results from "../lib/results.js";
import type * as lib_roster from "../lib/roster.js";
import type * as lib_scheduleBuilder from "../lib/scheduleBuilder.js";
import type * as lib_scheduleBuilderOptions from "../lib/scheduleBuilderOptions.js";
import type * as lib_scheduleBuilderTypes from "../lib/scheduleBuilderTypes.js";
import type * as lib_scheduleChanges from "../lib/scheduleChanges.js";
import type * as lib_scheduleExport from "../lib/scheduleExport.js";
import type * as lib_scheduleLayout from "../lib/scheduleLayout.js";
import type * as lib_schedulePublishing from "../lib/schedulePublishing.js";
import type * as lib_scheduleRosterDiff from "../lib/scheduleRosterDiff.js";
import type * as lib_shrinkGuard from "../lib/shrinkGuard.js";
import type * as lib_sort from "../lib/sort.js";
import type * as lib_sport80Sites from "../lib/sport80Sites.js";
import type * as lib_startList from "../lib/startList.js";
import type * as lib_tokens from "../lib/tokens.js";
import type * as lib_upcomingEntry from "../lib/upcomingEntry.js";
import type * as lib_validation from "../lib/validation.js";
import type * as lib_viewKeys from "../lib/viewKeys.js";
import type * as lib_views from "../lib/views.js";
import type * as lib_wch from "../lib/wch.js";
import type * as lib_webhookSignature from "../lib/webhookSignature.js";
import type * as lib_weightClass from "../lib/weightClass.js";
import type * as lib_wrapped from "../lib/wrapped.js";
import type * as lib_wsoSources from "../lib/wsoSources.js";
import type * as lib_xlsx from "../lib/xlsx.js";
import type * as lifters from "../lifters.js";
import type * as mcpAccess from "../mcpAccess.js";
import type * as mcpHttp from "../mcpHttp.js";
import type * as mcpWorker from "../mcpWorker.js";
import type * as meetNames from "../meetNames.js";
import type * as meetSubmissions from "../meetSubmissions.js";
import type * as meets from "../meets.js";
import type * as migrations from "../migrations.js";
import type * as parity from "../parity.js";
import type * as reference from "../reference.js";
import type * as resultDateChecks from "../resultDateChecks.js";
import type * as resultMatches from "../resultMatches.js";
import type * as results from "../results.js";
import type * as scheduleBuilder from "../scheduleBuilder.js";
import type * as scheduleBuilderLoad from "../scheduleBuilderLoad.js";
import type * as schedulePublications from "../schedulePublications.js";
import type * as scrapers_bwlRecords from "../scrapers/bwlRecords.js";
import type * as scrapers_bwlStandards from "../scrapers/bwlStandards.js";
import type * as scrapers_entries from "../scrapers/entries.js";
import type * as scrapers_entryTargets from "../scrapers/entryTargets.js";
import type * as scrapers_intlRankings from "../scrapers/intlRankings.js";
import type * as scrapers_iwfRecords from "../scrapers/iwfRecords.js";
import type * as scrapers_lib_browserless from "../scrapers/lib/browserless.js";
import type * as scrapers_lib_budget from "../scrapers/lib/budget.js";
import type * as scrapers_lib_countries from "../scrapers/lib/countries.js";
import type * as scrapers_lib_csv from "../scrapers/lib/csv.js";
import type * as scrapers_lib_diff from "../scrapers/lib/diff.js";
import type * as scrapers_lib_federationStandards from "../scrapers/lib/federationStandards.js";
import type * as scrapers_lib_html from "../scrapers/lib/html.js";
import type * as scrapers_lib_http from "../scrapers/lib/http.js";
import type * as scrapers_lib_incompleteChain from "../scrapers/lib/incompleteChain.js";
import type * as scrapers_lib_numbers from "../scrapers/lib/numbers.js";
import type * as scrapers_lib_pdf from "../scrapers/lib/pdf.js";
import type * as scrapers_lib_prune from "../scrapers/lib/prune.js";
import type * as scrapers_lib_recordRows from "../scrapers/lib/recordRows.js";
import type * as scrapers_lib_recordSync from "../scrapers/lib/recordSync.js";
import type * as scrapers_lib_sport80Api from "../scrapers/lib/sport80Api.js";
import type * as scrapers_lib_states from "../scrapers/lib/states.js";
import type * as scrapers_lib_transientFetch from "../scrapers/lib/transientFetch.js";
import type * as scrapers_lib_xlsxRead from "../scrapers/lib/xlsxRead.js";
import type * as scrapers_lifters from "../scrapers/lifters.js";
import type * as scrapers_meets from "../scrapers/meets.js";
import type * as scrapers_parse_bwlRecords from "../scrapers/parse/bwlRecords.js";
import type * as scrapers_parse_bwlStandards from "../scrapers/parse/bwlStandards.js";
import type * as scrapers_parse_entries from "../scrapers/parse/entries.js";
import type * as scrapers_parse_holder from "../scrapers/parse/holder.js";
import type * as scrapers_parse_intlRankings from "../scrapers/parse/intlRankings.js";
import type * as scrapers_parse_iwfRecords from "../scrapers/parse/iwfRecords.js";
import type * as scrapers_parse_iwfSite from "../scrapers/parse/iwfSite.js";
import type * as scrapers_parse_meets from "../scrapers/parse/meets.js";
import type * as scrapers_parse_owlcms from "../scrapers/parse/owlcms.js";
import type * as scrapers_parse_records from "../scrapers/parse/records.js";
import type * as scrapers_parse_sport80 from "../scrapers/parse/sport80.js";
import type * as scrapers_parse_standards from "../scrapers/parse/standards.js";
import type * as scrapers_parse_umwf from "../scrapers/parse/umwf.js";
import type * as scrapers_parse_usamw from "../scrapers/parse/usamw.js";
import type * as scrapers_parse_usamwEvents from "../scrapers/parse/usamwEvents.js";
import type * as scrapers_parse_usamwResults from "../scrapers/parse/usamwResults.js";
import type * as scrapers_parse_watchedPages from "../scrapers/parse/watchedPages.js";
import type * as scrapers_parse_wchMastersRecords from "../scrapers/parse/wchMastersRecords.js";
import type * as scrapers_parse_wchQualifyingTotals from "../scrapers/parse/wchQualifyingTotals.js";
import type * as scrapers_parse_wchRecords from "../scrapers/parse/wchRecords.js";
import type * as scrapers_parse_wchStandards from "../scrapers/parse/wchStandards.js";
import type * as scrapers_parse_wso_common from "../scrapers/parse/wso/common.js";
import type * as scrapers_parse_wso_flat from "../scrapers/parse/wso/flat.js";
import type * as scrapers_parse_wso_illinois from "../scrapers/parse/wso/illinois.js";
import type * as scrapers_parse_wso_missouriValley from "../scrapers/parse/wso/missouriValley.js";
import type * as scrapers_parse_wso_mountainSouth from "../scrapers/parse/wso/mountainSouth.js";
import type * as scrapers_parse_wso_newEngland from "../scrapers/parse/wso/newEngland.js";
import type * as scrapers_parse_wso_newJersey from "../scrapers/parse/wso/newJersey.js";
import type * as scrapers_parse_wso_newYork from "../scrapers/parse/wso/newYork.js";
import type * as scrapers_parse_wso_ohio from "../scrapers/parse/wso/ohio.js";
import type * as scrapers_parse_wso_pawv from "../scrapers/parse/wso/pawv.js";
import type * as scrapers_parse_wso_sideBySide from "../scrapers/parse/wso/sideBySide.js";
import type * as scrapers_parse_wso_tnky from "../scrapers/parse/wso/tnky.js";
import type * as scrapers_parse_wso_usawTemplate from "../scrapers/parse/wso/usawTemplate.js";
import type * as scrapers_queries from "../scrapers/queries.js";
import type * as scrapers_records from "../scrapers/records.js";
import type * as scrapers_sport80 from "../scrapers/sport80.js";
import type * as scrapers_standards from "../scrapers/standards.js";
import type * as scrapers_umwf from "../scrapers/umwf.js";
import type * as scrapers_urlwatch from "../scrapers/urlwatch.js";
import type * as scrapers_usamw from "../scrapers/usamw.js";
import type * as scrapers_usamwEvents from "../scrapers/usamwEvents.js";
import type * as scrapers_watchedPageState from "../scrapers/watchedPageState.js";
import type * as scrapers_wchQualifyingTotals from "../scrapers/wchQualifyingTotals.js";
import type * as scrapers_wchRecords from "../scrapers/wchRecords.js";
import type * as scrapers_wchStandards from "../scrapers/wchStandards.js";
import type * as scrapers_wsoRecords from "../scrapers/wsoRecords.js";
import type * as system from "../system.js";
import type * as users from "../users.js";
import type * as views from "../views.js";
import type * as views_builders from "../views/builders.js";
import type * as views_meetIndex from "../views/meetIndex.js";
import type * as views_rebuild from "../views/rebuild.js";
import type * as views_refresh from "../views/refresh.js";
import type * as views_searchDirectory from "../views/searchDirectory.js";
import type * as views_shared from "../views/shared.js";
<<<<<<< HEAD
import type * as scrapers_parse_wchMastersRecords from "../scrapers/parse/wchMastersRecords.js";
import type * as scrapers_parse_wchRecords from "../scrapers/parse/wchRecords.js";
=======
import type * as scrapers_parse_wchQualifyingTotals from "../scrapers/parse/wchQualifyingTotals.js";
import type * as scrapers_parse_wchStandards from "../scrapers/parse/wchStandards.js";
>>>>>>> wch-standards
import type * as scrapers_parse_wso_common from "../scrapers/parse/wso/common.js";
import type * as scrapers_parse_wso_flat from "../scrapers/parse/wso/flat.js";
import type * as scrapers_parse_wso_illinois from "../scrapers/parse/wso/illinois.js";
import type * as scrapers_parse_wso_missouriValley from "../scrapers/parse/wso/missouriValley.js";
import type * as scrapers_parse_wso_mountainSouth from "../scrapers/parse/wso/mountainSouth.js";
import type * as scrapers_parse_wso_newEngland from "../scrapers/parse/wso/newEngland.js";
import type * as scrapers_parse_wso_newJersey from "../scrapers/parse/wso/newJersey.js";
import type * as scrapers_parse_wso_newYork from "../scrapers/parse/wso/newYork.js";
import type * as scrapers_parse_wso_ohio from "../scrapers/parse/wso/ohio.js";
import type * as scrapers_parse_wso_pawv from "../scrapers/parse/wso/pawv.js";
import type * as scrapers_parse_wso_sideBySide from "../scrapers/parse/wso/sideBySide.js";
import type * as scrapers_parse_wso_tnky from "../scrapers/parse/wso/tnky.js";
import type * as scrapers_parse_wso_usawTemplate from "../scrapers/parse/wso/usawTemplate.js";
import type * as scrapers_queries from "../scrapers/queries.js";
import type * as scrapers_records from "../scrapers/records.js";
import type * as scrapers_sport80 from "../scrapers/sport80.js";
import type * as scrapers_standards from "../scrapers/standards.js";
import type * as scrapers_umwf from "../scrapers/umwf.js";
import type * as scrapers_urlwatch from "../scrapers/urlwatch.js";
import type * as scrapers_usamw from "../scrapers/usamw.js";
import type * as scrapers_usamwEvents from "../scrapers/usamwEvents.js";
import type * as scrapers_watchedPageState from "../scrapers/watchedPageState.js";
<<<<<<< HEAD
import type * as scrapers_wchRecords from "../scrapers/wchRecords.js";
=======
import type * as scrapers_wchQualifyingTotals from "../scrapers/wchQualifyingTotals.js";
import type * as scrapers_wchStandards from "../scrapers/wchStandards.js";
>>>>>>> wch-standards
import type * as scrapers_wsoRecords from "../scrapers/wsoRecords.js";
import type * as system from "../system.js";
import type * as users from "../users.js";
import type * as views from "../views.js";
import type * as views_builders from "../views/builders.js";
import type * as views_meetIndex from "../views/meetIndex.js";
import type * as views_rebuild from "../views/rebuild.js";
import type * as views_refresh from "../views/refresh.js";
import type * as views_searchDirectory from "../views/searchDirectory.js";
import type * as views_shared from "../views/shared.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accessPass: typeof accessPass;
  apiTokens: typeof apiTokens;
  connectors: typeof connectors;
  cronJobs: typeof cronJobs;
  cronStatus: typeof cronStatus;
  crons: typeof crons;
  deviceLogin: typeof deviceLogin;
  entitlements: typeof entitlements;
  http: typeof http;
  ingest: typeof ingest;
  "ingest/hints": typeof ingest_hints;
  "ingest/meets": typeof ingest_meets;
  "ingest/records": typeof ingest_records;
  "ingest/reference": typeof ingest_reference;
  "ingest/results": typeof ingest_results;
  "ingest/rosters": typeof ingest_rosters;
  "ingest/shared": typeof ingest_shared;
  "lib/access": typeof lib_access;
  "lib/attempts": typeof lib_attempts;
  "lib/base64": typeof lib_base64;
  "lib/boundedRead": typeof lib_boundedRead;
  "lib/clubStats": typeof lib_clubStats;
  "lib/clubs": typeof lib_clubs;
  "lib/concurrency": typeof lib_concurrency;
  "lib/cronAlerts": typeof lib_cronAlerts;
  "lib/cronGate": typeof lib_cronGate;
  "lib/cronSchedule": typeof lib_cronSchedule;
  "lib/dates": typeof lib_dates;
  "lib/directory": typeof lib_directory;
  "lib/elite": typeof lib_elite;
  "lib/email": typeof lib_email;
  "lib/errors": typeof lib_errors;
  "lib/etag": typeof lib_etag;
  "lib/federations": typeof lib_federations;
  "lib/gender": typeof lib_gender;
  "lib/heartbeat": typeof lib_heartbeat;
  "lib/history": typeof lib_history;
  "lib/json": typeof lib_json;
  "lib/jwt": typeof lib_jwt;
  "lib/leaderboard": typeof lib_leaderboard;
  "lib/lifterCandidates": typeof lib_lifterCandidates;
  "lib/lifterHistory": typeof lib_lifterHistory;
  "lib/lifterKeys": typeof lib_lifterKeys;
  "lib/lifters": typeof lib_lifters;
  "lib/logLines": typeof lib_logLines;
  "lib/mcp": typeof lib_mcp;
  "lib/meetData": typeof lib_meetData;
  "lib/meetNameMatch": typeof lib_meetNameMatch;
  "lib/meetStatus": typeof lib_meetStatus;
  "lib/meetSubmissions": typeof lib_meetSubmissions;
  "lib/meetSummary": typeof lib_meetSummary;
  "lib/memberIds": typeof lib_memberIds;
  "lib/nameSearch": typeof lib_nameSearch;
  "lib/names": typeof lib_names;
  "lib/normalize": typeof lib_normalize;
  "lib/placings": typeof lib_placings;
  "lib/plausible": typeof lib_plausible;
  "lib/prs": typeof lib_prs;
  "lib/readBudget": typeof lib_readBudget;
  "lib/referenceData": typeof lib_referenceData;
  "lib/referenceFilters": typeof lib_referenceFilters;
  "lib/referenceViews": typeof lib_referenceViews;
  "lib/resultDateBaseline": typeof lib_resultDateBaseline;
  "lib/resultDateReview": typeof lib_resultDateReview;
  "lib/resultDates": typeof lib_resultDates;
  "lib/results": typeof lib_results;
  "lib/roster": typeof lib_roster;
  "lib/scheduleBuilder": typeof lib_scheduleBuilder;
  "lib/scheduleBuilderOptions": typeof lib_scheduleBuilderOptions;
  "lib/scheduleBuilderTypes": typeof lib_scheduleBuilderTypes;
  "lib/scheduleChanges": typeof lib_scheduleChanges;
  "lib/scheduleExport": typeof lib_scheduleExport;
  "lib/scheduleLayout": typeof lib_scheduleLayout;
  "lib/schedulePublishing": typeof lib_schedulePublishing;
  "lib/scheduleRosterDiff": typeof lib_scheduleRosterDiff;
  "lib/shrinkGuard": typeof lib_shrinkGuard;
  "lib/sort": typeof lib_sort;
  "lib/sport80Sites": typeof lib_sport80Sites;
  "lib/startList": typeof lib_startList;
  "lib/tokens": typeof lib_tokens;
  "lib/upcomingEntry": typeof lib_upcomingEntry;
  "lib/validation": typeof lib_validation;
  "lib/viewKeys": typeof lib_viewKeys;
  "lib/views": typeof lib_views;
  "lib/wch": typeof lib_wch;
  "lib/webhookSignature": typeof lib_webhookSignature;
  "lib/weightClass": typeof lib_weightClass;
  "lib/wrapped": typeof lib_wrapped;
  "lib/wsoSources": typeof lib_wsoSources;
  "lib/xlsx": typeof lib_xlsx;
  lifters: typeof lifters;
  mcpAccess: typeof mcpAccess;
  mcpHttp: typeof mcpHttp;
  mcpWorker: typeof mcpWorker;
  meetNames: typeof meetNames;
  meetSubmissions: typeof meetSubmissions;
  meets: typeof meets;
  migrations: typeof migrations;
  parity: typeof parity;
  reference: typeof reference;
  resultDateChecks: typeof resultDateChecks;
  resultMatches: typeof resultMatches;
  results: typeof results;
  scheduleBuilder: typeof scheduleBuilder;
  scheduleBuilderLoad: typeof scheduleBuilderLoad;
  schedulePublications: typeof schedulePublications;
  "scrapers/bwlRecords": typeof scrapers_bwlRecords;
  "scrapers/bwlStandards": typeof scrapers_bwlStandards;
  "scrapers/entries": typeof scrapers_entries;
  "scrapers/entryTargets": typeof scrapers_entryTargets;
  "scrapers/intlRankings": typeof scrapers_intlRankings;
  "scrapers/iwfRecords": typeof scrapers_iwfRecords;
  "scrapers/lib/browserless": typeof scrapers_lib_browserless;
  "scrapers/lib/budget": typeof scrapers_lib_budget;
  "scrapers/lib/countries": typeof scrapers_lib_countries;
  "scrapers/lib/csv": typeof scrapers_lib_csv;
  "scrapers/lib/diff": typeof scrapers_lib_diff;
  "scrapers/lib/federationStandards": typeof scrapers_lib_federationStandards;
  "scrapers/lib/html": typeof scrapers_lib_html;
  "scrapers/lib/http": typeof scrapers_lib_http;
  "scrapers/lib/incompleteChain": typeof scrapers_lib_incompleteChain;
  "scrapers/lib/numbers": typeof scrapers_lib_numbers;
  "scrapers/lib/pdf": typeof scrapers_lib_pdf;
  "scrapers/lib/prune": typeof scrapers_lib_prune;
  "scrapers/lib/recordRows": typeof scrapers_lib_recordRows;
  "scrapers/lib/recordSync": typeof scrapers_lib_recordSync;
  "scrapers/lib/sport80Api": typeof scrapers_lib_sport80Api;
  "scrapers/lib/states": typeof scrapers_lib_states;
  "scrapers/lib/transientFetch": typeof scrapers_lib_transientFetch;
  "scrapers/lib/xlsxRead": typeof scrapers_lib_xlsxRead;
  "scrapers/lifters": typeof scrapers_lifters;
  "scrapers/meets": typeof scrapers_meets;
  "scrapers/parse/bwlRecords": typeof scrapers_parse_bwlRecords;
  "scrapers/parse/bwlStandards": typeof scrapers_parse_bwlStandards;
  "scrapers/parse/entries": typeof scrapers_parse_entries;
  "scrapers/parse/holder": typeof scrapers_parse_holder;
  "scrapers/parse/intlRankings": typeof scrapers_parse_intlRankings;
  "scrapers/parse/iwfRecords": typeof scrapers_parse_iwfRecords;
  "scrapers/parse/iwfSite": typeof scrapers_parse_iwfSite;
  "scrapers/parse/meets": typeof scrapers_parse_meets;
  "scrapers/parse/owlcms": typeof scrapers_parse_owlcms;
  "scrapers/parse/records": typeof scrapers_parse_records;
  "scrapers/parse/sport80": typeof scrapers_parse_sport80;
  "scrapers/parse/standards": typeof scrapers_parse_standards;
  "scrapers/parse/umwf": typeof scrapers_parse_umwf;
  "scrapers/parse/usamw": typeof scrapers_parse_usamw;
  "scrapers/parse/usamwEvents": typeof scrapers_parse_usamwEvents;
  "scrapers/parse/usamwResults": typeof scrapers_parse_usamwResults;
  "scrapers/parse/watchedPages": typeof scrapers_parse_watchedPages;
  "scrapers/parse/wchMastersRecords": typeof scrapers_parse_wchMastersRecords;
  "scrapers/parse/wchQualifyingTotals": typeof scrapers_parse_wchQualifyingTotals;
  "scrapers/parse/wchRecords": typeof scrapers_parse_wchRecords;
  "scrapers/parse/wchStandards": typeof scrapers_parse_wchStandards;
  "scrapers/parse/wso/common": typeof scrapers_parse_wso_common;
  "scrapers/parse/wso/flat": typeof scrapers_parse_wso_flat;
  "scrapers/parse/wso/illinois": typeof scrapers_parse_wso_illinois;
  "scrapers/parse/wso/missouriValley": typeof scrapers_parse_wso_missouriValley;
  "scrapers/parse/wso/mountainSouth": typeof scrapers_parse_wso_mountainSouth;
  "scrapers/parse/wso/newEngland": typeof scrapers_parse_wso_newEngland;
  "scrapers/parse/wso/newJersey": typeof scrapers_parse_wso_newJersey;
  "scrapers/parse/wso/newYork": typeof scrapers_parse_wso_newYork;
  "scrapers/parse/wso/ohio": typeof scrapers_parse_wso_ohio;
  "scrapers/parse/wso/pawv": typeof scrapers_parse_wso_pawv;
  "scrapers/parse/wso/sideBySide": typeof scrapers_parse_wso_sideBySide;
  "scrapers/parse/wso/tnky": typeof scrapers_parse_wso_tnky;
  "scrapers/parse/wso/usawTemplate": typeof scrapers_parse_wso_usawTemplate;
  "scrapers/queries": typeof scrapers_queries;
  "scrapers/records": typeof scrapers_records;
  "scrapers/sport80": typeof scrapers_sport80;
  "scrapers/standards": typeof scrapers_standards;
  "scrapers/umwf": typeof scrapers_umwf;
  "scrapers/urlwatch": typeof scrapers_urlwatch;
  "scrapers/usamw": typeof scrapers_usamw;
  "scrapers/usamwEvents": typeof scrapers_usamwEvents;
  "scrapers/watchedPageState": typeof scrapers_watchedPageState;
  "scrapers/wchQualifyingTotals": typeof scrapers_wchQualifyingTotals;
  "scrapers/wchRecords": typeof scrapers_wchRecords;
  "scrapers/wchStandards": typeof scrapers_wchStandards;
  "scrapers/wsoRecords": typeof scrapers_wsoRecords;
  system: typeof system;
  users: typeof users;
  views: typeof views;
  "views/builders": typeof views_builders;
  "views/meetIndex": typeof views_meetIndex;
  "views/rebuild": typeof views_rebuild;
  "views/refresh": typeof views_refresh;
  "views/searchDirectory": typeof views_searchDirectory;
  "views/shared": typeof views_shared;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
