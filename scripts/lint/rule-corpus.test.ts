import * as Effect from 'effect/Effect';

import { lintProbes, type LintFinding, type LintProbe } from './oxlint-probe';

const LINT_TIMEOUT_MS = 120_000;

type CorpusEntry = { rule: string; file: string; violation: string; clean: string };

const CORPUS: CorpusEntry[] = [
  {
    rule: 'meetcal-comments/no-comments',
    file: 'src/lib/corpus/comments.ts',
    violation: '// explains the next line\nexport const answer = 42;\n',
    clean:
      '/**\n * @jest-environment-options {"deviceTimeZone": "America/Los_Angeles"}\n */\n/// <reference types="node" />\n// oxlint-disable-next-line no-var -- probing a suppression that carries its reason\nexport const answer = 42;\n',
  },
  {
    rule: 'meetcal-casts/no-cast-through-unknown',
    file: 'src/lib/corpus/doubleCast.ts',
    violation: 'declare const value: string;\nexport const count = value as unknown as number;\n',
    clean: 'declare const value: string;\nexport const count = Number(value);\n',
  },
  {
    rule: 'meetcal-casts/no-json-parse-cast',
    file: 'convex/lib/corpus/jsonCast.ts',
    violation: 'export const parsed = JSON.parse("{}") as { a: number };\n',
    clean: 'export const parsed: unknown = JSON.parse("{}");\n',
  },
  {
    rule: 'meetcal-errors/no-message-compare',
    file: 'src/lib/corpus/messageCompare.ts',
    violation: 'export const isMissing = (error: unknown) => error instanceof Error && error.message === "no_calendar";\n',
    clean: 'class MissingError extends Error {}\nexport const isMissing = (error: unknown) => error instanceof MissingError;\n',
  },
  {
    rule: 'meetcal-errors/no-message-compare',
    file: 'convex/lib/corpus/messageSearch.ts',
    violation: 'export const isTimeout = (failure: { cause?: Error }) => Boolean(failure.cause?.message.includes("timeout"));\n',
    clean: 'export const mentionsTimeout = (toast: { message: string }) => toast.message.includes("timeout");\n',
  },
  {
    rule: 'meetcal-effects/generators-run-by-effect',
    file: 'src/lib/corpus/plainGenerator.ts',
    violation: 'import * as Effect from "effect/Effect";\nfunction* steps() {\n  yield* Effect.void;\n}\nexport const run = Effect.gen(function* () {\n  yield* steps();\n});\n',
    clean:
      'import * as Effect from "effect/Effect";\nconst steps = Effect.fnUntraced(function* () {\n  yield* Effect.void;\n});\nexport const run = Effect.fn("run")(function* () {\n  yield* steps();\n});\n',
  },
  {
    rule: 'meetcal-effects/generators-run-by-effect',
    file: 'src/lib/corpus/generatorMethod.ts',
    violation: 'export const steps = { *each() {\n  yield 1;\n} };\n',
    clean: 'export const steps = { each: () => [1] };\n',
  },
  {
    rule: 'meetcal-effects/generators-run-by-effect',
    file: 'src/lib/corpus/delegatedList.ts',
    violation: 'import * as Effect from "effect/Effect";\nexport const run = Effect.gen(function* () {\n  yield* [Effect.void];\n});\n',
    clean: 'import * as Effect from "effect/Effect";\nexport const run = Effect.gen(function* () {\n  yield* Effect.all([Effect.void]);\n});\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseFunction.ts',
    violation: 'export async function load(url: string) {\n  return (await fetch(url)).status;\n}\n',
    clean: 'import * as Effect from "effect/Effect";\nimport { attempting } from "@/lib/effects";\nexport const load = (url: string) => attempting(() => fetch(url)).pipe(Effect.map(({ status }) => status));\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseAnswer.ts',
    violation: 'export function load(url: string): Promise<Response> {\n  return fetch(url);\n}\n',
    clean: 'export type Load = (url: string) => Promise<Response>;\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseOrNothing.ts',
    violation: 'export function load(url: string): PromiseLike<Response> | null {\n  return url ? fetch(url) : null;\n}\n',
    clean: 'export function load(url: string): string | null {\n  return url || null;\n}\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseTyped.ts',
    violation: 'export const load: (url: string) => Promise<Response> = (url) => fetch(url);\n',
    clean: 'export const named: (url: string) => string = (url) => url;\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseTypedOrNothing.ts',
    violation: 'export const load: ((url: string) => Promise<Response>) | null = (url) => fetch(url);\n',
    clean: 'export const named: ((url: string) => string) | null = (url) => url;\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseField.ts',
    violation: 'export class Loader {\n  load: (url: string) => Promise<Response> = (url) => fetch(url);\n}\n',
    clean: 'export class Loader {\n  named: (url: string) => string = (url) => url;\n}\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseMade.ts',
    violation: 'export const waited = () => new Promise((resolve) => setTimeout(resolve, 5));\n',
    clean: 'import * as Effect from "effect/Effect";\nexport const waited = Effect.sleep(5);\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseTogether.ts',
    violation: 'declare const loads: Promise<number>[];\nexport const loaded = Promise.all(loads);\n',
    clean: 'import * as Effect from "effect/Effect";\ndeclare const loads: Effect.Effect<number>[];\nexport const loaded = Effect.all(loads);\n',
  },
  {
    rule: 'meetcal-effects/no-promise-code',
    file: 'src/lib/corpus/promiseChain.ts',
    violation: 'declare const loading: Promise<number>;\nexport const loaded = loading.catch(() => 0);\n',
    clean: 'import * as Effect from "effect/Effect";\ndeclare const loading: Effect.Effect<number, Error>;\nexport const loaded = loading.pipe(Effect.catch(() => Effect.succeed(0)));\n',
  },
  {
    rule: 'meetcal-network/no-whole-request-timeout',
    file: 'src/lib/corpus/timeout.ts',
    violation: 'export const signal = AbortSignal.timeout(5000);\n',
    clean: 'export const controller = new AbortController();\n',
  },
  {
    rule: 'meetcal-network/no-whole-request-timeout',
    file: 'src/lib/corpus/timerAbort.ts',
    violation: 'const controller = new AbortController();\nsetTimeout(() => controller.abort(), 5000);\nexport { controller };\n',
    clean: 'const controller = new AbortController();\nsetTimeout(() => console.log(controller.signal.aborted), 5000);\nexport { controller };\n',
  },
  {
    rule: 'eslint/no-restricted-properties',
    file: 'convex/corpus/collect.ts',
    violation: 'declare const query: { collect(): Promise<unknown[]>; take(n: number): Promise<unknown[]> };\nexport const rows = query.collect();\n',
    clean: 'declare const query: { collect(): Promise<unknown[]>; take(n: number): Promise<unknown[]> };\nexport const rows = query.take(10);\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/sheet.tsx',
    violation: 'import { Modal } from "react-native";\nexport { Modal };\n',
    clean: 'import { ModalCard } from "@/components/ui/ModalCard";\nimport { View } from "react-native";\nexport { ModalCard, View };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/defaultSheet.tsx',
    violation: 'import ReactNative from "react-native";\nexport const Sheet = ReactNative.Modal;\n',
    clean: 'import { ModalCard } from "@/components/ui/ModalCard";\nimport { View } from "react-native";\nexport { ModalCard, View };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/deepSheet.tsx',
    violation: 'import Modal from "react-native/Libraries/Modal/Modal";\nexport { Modal };\n',
    clean: 'import { ModalCard } from "@/components/ui/ModalCard";\nimport { View } from "react-native";\nexport { ModalCard, View };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/handBuiltCard.tsx',
    violation: 'import { AppModal } from "@/components/ui/AppModal";\nexport { AppModal };\n',
    clean: 'import { ModalCard } from "@/components/ui/ModalCard";\nexport { ModalCard };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/searchBar.tsx',
    violation: 'import { TextInput } from "react-native";\nexport { TextInput };\n',
    clean: 'import { SearchField } from "@/components/ui/SearchField";\nexport { SearchField };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/loadFailure.tsx',
    violation: 'import { loadFailureCopy } from "@/lib/load-failure";\nexport { loadFailureCopy };\n',
    clean: 'import { LoadFailureState } from "@/components/ui/LoadFailureState";\nexport { LoadFailureState };\n',
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/components/corpus/upgradeRow.tsx',
    violation:
      "import { useRouter } from 'expo-router';\nexport function useUpgrade() {\n  const router = useRouter();\n  return () => router.push('/shared-screens/paywall');\n}\n",
    clean:
      "import { useRequirePremium } from '@/hooks/useRequirePremium';\nexport function useUpgrade() {\n  const { requirePremium } = useRequirePremium();\n  return () => requirePremium({ feature: 'athlete-bests' });\n}\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/hooks/corpus/connection.ts',
    violation: "import { addEventListener } from '@react-native-community/netinfo';\nexport { addEventListener };\n",
    clean: "import { onReconnect } from '@/lib/networkUtils';\nexport { onReconnect };\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/sessionStart.ts',
    violation: "import { convertZonedLocalToUTC } from '@/utils/timezone';\nexport { convertZonedLocalToUTC };\n",
    clean: "import { sessionStartMs } from '@/utils/timezone';\nexport { sessionStartMs };\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/hooks/corpus/meetsList.ts',
    violation: "import { cachedMeets } from '@/lib/database/meets-list-cache';\nexport { cachedMeets };\n",
    clean: "import { meetsListResource } from '@/lib/database/meets-list-resource';\nexport { meetsListResource };\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/contexts/corpus/requiredContext.ts',
    violation: "import { createContext } from 'react';\nexport const Lift = createContext<string | undefined>(undefined);\n",
    clean:
      "import { createRequiredContext } from '@/contexts/createRequiredContext';\nexport const [LiftProvider, useLift] = createRequiredContext<string>('Lift');\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/namespaceMeets.ts',
    violation: "import * as meetsApi from '@/lib/api/meets-api';\nexport const meets = () => meetsApi.meetsList;\n",
    clean: "import * as meetsApi from '@/lib/api/meets-api';\nexport const meet = (name: string) => meetsApi.fetchApiMeetByName(name);\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/namespaceStart.ts',
    violation: "import * as timezone from '@/utils/timezone';\nexport const start = timezone.convertZonedLocalToUTC('2026-06-20', '9:00 AM', 'America/New_York');\n",
    clean: "import * as timezone from '@/utils/timezone';\nexport const start = timezone.sessionStartMs;\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/destructuredNamespace.ts',
    violation: "import * as meetsApi from '@/lib/api/meets-api';\nconst { meetsList } = meetsApi;\nexport { meetsList };\n",
    clean: "import * as meetsApi from '@/lib/api/meets-api';\nconst { fetchApiMeetByName } = meetsApi;\nexport { fetchApiMeetByName };\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/dynamicNetInfo.ts',
    violation: "export const load = async () => await import('@react-native-community/netinfo');\n",
    clean: "export const load = async () => await import('@/lib/networkUtils');\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/dynamicMember.ts',
    violation: "export const load = async () => (await import('@/lib/api/meets-api')).meetsList;\n",
    clean: "export const load = async (name: string) => (await import('@/lib/api/meets-api')).fetchApiMeetByName(name);\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/dynamicDestructured.ts',
    violation: "export async function load() {\n  const { meetsList } = await import('@/lib/api/meets-api');\n  return meetsList;\n}\n",
    clean: "export async function load(name: string) {\n  const { fetchApiMeetByName } = await import('@/lib/api/meets-api');\n  return fetchApiMeetByName(name);\n}\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/dynamicNamespace.ts',
    violation: "export async function load() {\n  const meetsApi = await import('@/lib/api/meets-api');\n  return meetsApi.meetsList;\n}\n",
    clean: "export async function load(name: string) {\n  const meetsApi = await import('@/lib/api/meets-api');\n  return meetsApi.fetchApiMeetByName(name);\n}\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'src/lib/corpus/dynamicThen.ts',
    violation: "export const load = () => import('@/lib/api/meets-api').then((meetsApi) => meetsApi.meetsList);\nexport const pick = () => import('@/lib/api/meets-api').then(({ meetsList }) => meetsList());\n",
    clean: "export const load = (name: string) => import('@/lib/api/meets-api').then(({ fetchApiMeetByName }) => fetchApiMeetByName(name));\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'convex/scrapers/corpus/directSync.ts',
    violation: "import { internal } from '../../_generated/api';\nexport const upsert = internal.ingest.upsertRecords;\n",
    clean: "import { syncRecordType } from '../lib/recordSync';\nexport const sync = syncRecordType;\n",
  },
  {
    rule: 'meetcal-owners/one-owner',
    file: 'convex/scrapers/parse/corpus/liftUnion.ts',
    violation: "export type LiftField = 'snatchRecord' | 'cjRecord' | 'totalRecord';\n",
    clean: "import type { LiftName, RecordClass } from '../recordClass';\nexport const snatchOf = (record: RecordClass) => record.snatchRecord;\nexport type Lift = LiftName;\n",
  },
  {
    rule: 'eslint/no-restricted-imports',
    file: 'src/components/corpus/effectImport.tsx',
    violation: "import { Effect } from 'effect';\nexport const one = Effect.succeed(1);\n",
    clean: "import * as Effect from 'effect/Effect';\nexport const one = Effect.succeed(1);\n",
  },
  {
    rule: 'eslint/no-restricted-imports',
    file: 'convex/lib/corpus/effectImport.ts',
    violation: "import { Effect } from 'effect';\nexport const one = Effect.succeed(1);\n",
    clean: "import * as Effect from 'effect/Effect';\nexport const one = Effect.succeed(1);\n",
  },
  {
    rule: 'eslint/no-restricted-imports',
    file: 'scripts/corpus/effectImport.ts',
    violation: "import { Effect } from 'effect';\nexport const one = Effect.succeed(1);\n",
    clean: "import * as Effect from 'effect/Effect';\nexport const one = Effect.succeed(1);\n",
  },
  {
    rule: 'meetcal-colors/no-color-literal',
    file: 'src/components/corpus/iconColor.tsx',
    violation: 'export const iconColor = "#FFB340";\nexport const overlay = `rgba(0,0,0,${0.4})`;\n',
    clean: 'import { Palette } from "@/constants/Palette";\nexport const iconColor = Palette.white;\nexport const sessionLabel = "#12";\n',
  },
  {
    rule: 'meetcal-colors/no-color-literal',
    file: 'src/components/corpus/namedColor.tsx',
    violation: 'import { ActivityIndicator } from "react-native";\nexport const Spinner = () => <ActivityIndicator color="white" />;\nexport const border = { borderColor: "red" };\n',
    clean: 'import { ActivityIndicator } from "react-native";\nimport { Palette } from "@/constants/Palette";\nexport const Spinner = () => <ActivityIndicator color={Palette.white} />;\nexport const border = { borderColor: "transparent", backgroundPreset: "white" };\n',
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/calendarDay.ts',
    violation: 'export const day = /^(\\d{4})-(\\d{2})-(\\d{2})$/;\n',
    clean: 'export const isDay = (text: string) => /^\\d{4}-\\d{2}-\\d{2}$/.test(text);\n',
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/components/corpus/clock.ts',
    violation: 'export const clock = /^(\\d{1,2}):(\\d{2})\\s*(AM|PM)$/i;\n',
    clean: "export { parseClockTime } from '@/utils/timezone';\n",
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/looseClock.ts',
    violation: String.raw`export const clock = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;`,
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/twoDigitClock.ts',
    violation: String.raw`export const clock = /^(\d{2}):(\d{2})$/;`,
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/rangeClock.ts',
    violation: String.raw`export const clock = /^([0-9]+):([0-9]+)$/;`,
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/namedDay.ts',
    violation: String.raw`export const day = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;`,
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/builtDay.ts',
    violation: String.raw`export const day = new RegExp('^(\\d{4})-(\\d{2})-(\\d{2})$');`,
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/calledClock.ts',
    violation: 'export const clock = RegExp(String.raw`^(\\d{1,2}):(\\d{2})`);',
    clean: String.raw`export const isClock = (text: string) => /^\d{1,2}:\d{2}$/.test(text);
export const day = /^(\d{4}-\d{2}-\d{2})T/;
export const time = new RegExp('^\\d{2}:\\d{2}$');`,
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/splitDay.ts',
    violation: "export const parts = (date: string) => date.split('-').map(Number);\n",
    clean:
      "export const words = (slug: string) => slug.split('-').map((word) => word.toUpperCase());\nexport const seat = (id: string) => Number(id.split('-')[1]);\n",
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/mappedDay.ts',
    violation: 'export const parts = (date: string) => date.split(/-/).map((part) => Number.parseInt(part, 10));\n',
    clean: "export const clock = (time: string) => time.split(' ').map(Number);\n",
  },
  {
    rule: 'meetcal-dates/one-date-parser',
    file: 'src/lib/corpus/destructuredDay.ts',
    violation: "export function label(date: string) {\n  const [, month, day] = date.split('-');\n  return `${month}/${day}`;\n}\n",
    clean: "export function label(key: string) {\n  const [club, meet] = key.split('-');\n  return `${club}/${meet}`;\n}\n",
  },
  {
    rule: 'meetcal-tests/no-async-storage-mock',
    file: 'src/lib/corpus/templateMock.test.ts',
    violation: 'jest.mock(`@react-native-async-storage/async-storage`, () => ({ getItem: jest.fn() }));\n',
    clean: 'jest.doMock(`@/lib/api/meets-api`, () => ({ fetchApiMeetByName: jest.fn() }));\n',
  },
  {
    rule: 'meetcal-tests/no-async-storage-mock',
    file: 'src/lib/corpus/storage.test.ts',
    violation: 'jest.mock("@react-native-async-storage/async-storage", () => ({ getItem: jest.fn() }));\n',
    clean:
      'import AsyncStorage from "@react-native-async-storage/async-storage";\njest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("disk"));\n',
  },
  {
    rule: 'meetcal-tests/no-async-storage-mock',
    file: 'src/lib/corpus/doMock.test.ts',
    violation: "jest.doMock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn() }));\n",
    clean: "jest.doMock('@/lib/api/meets-api', () => ({ fetchApiMeetByName: jest.fn() }));\n",
  },
  {
    rule: 'meetcal-tests/no-async-storage-mock',
    file: 'src/lib/corpus/setMock.test.ts',
    violation: "jest.setMock('@react-native-async-storage/async-storage', { getItem: jest.fn() });\n",
    clean: "jest.doMock('@/lib/api/meets-api', () => ({ fetchApiMeetByName: jest.fn() }));\n",
  },
  {
    rule: 'meetcal-tests/shared-waiting',
    file: 'src/hooks/corpus/waiting.test.tsx',
    violation: 'const flush = async () => {\n  await Promise.resolve();\n};\nfunction deferred() {}\nexport { deferred, flush };\n',
    clean:
      "import { deferred, flushEffects } from '@/test-support/async';\ndeclare const flushOutbox: () => Promise<void>;\nconst flushing = flushOutbox();\nexport { deferred, flushEffects, flushing };\n",
  },
  {
    rule: 'meetcal-labels/title-case',
    file: 'src/components/corpus/title.tsx',
    violation: 'import { EmptyState } from "@/components/ui/EmptyState";\nexport const Empty = () => <EmptyState title="No meets yet" />;\n',
    clean:
      'import { EmptyState } from "@/components/ui/EmptyState";\nexport const Empty = () => <EmptyState title="No Meets Yet" message="Check back soon" />;\nexport const button = { label: "Refresh", accessibilityLabel: "Refresh every meet" };\n',
  },
  {
    rule: 'meetcal-labels/title-case',
    file: 'src/components/corpus/failure.tsx',
    violation: 'import { LoadFailureState } from "@/components/ui/LoadFailureState";\nexport const Failed = () => <LoadFailureState subject="club list" isOffline onRetry={() => {}} />;\n',
    clean: 'import { LoadFailureState } from "@/components/ui/LoadFailureState";\nexport const Failed = () => <LoadFailureState subject="Club List" isOffline onRetry={() => {}} />;\n',
  },
  {
    rule: 'meetcal-labels/title-case',
    file: 'src/components/corpus/alert.ts',
    violation: 'import { Alert } from "react-native";\nexport const ask = () => Alert.alert("Leave Now", "Your changes are kept.", [{ text: "Not now" }]);\n',
    clean: 'import { Alert } from "react-native";\nexport const ask = () => Alert.alert("Leave This Page?", "your changes are kept", [{ text: "Not Now" }]);\n',
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/utils/corpus/layer.ts',
    violation: "export { thing } from '@/components/ui/Button';\n",
    clean: "export { thing } from '@/utils/dateTime';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/lib/corpus/relativeLayer.ts',
    violation: "export { thing } from '../../hooks/useThing';\n",
    clean: "export { thing } from '../api/transport';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/hooks/corpus/layer.ts',
    violation: "export { thing } from '@/components/ui/Button';\n",
    clean: "export { thing } from '@/contexts/ThingContext';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/contexts/corpus/layer.ts',
    violation: "export { thing } from '@/app/shared-screens/paywall';\n",
    clean: "export { thing } from '@/hooks/useThing';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/components/corpus/layer.ts',
    violation: "export { thing } from '@/app/shared-screens/paywall';\n",
    clean: "export { thing } from '@/hooks/useThing';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/app/corpus/screenRequest.ts',
    violation: "export { searchAthletesByName } from '@/lib/database/queries';\n",
    clean: "export { useNameSearch } from '@/hooks/useNameSearch';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'src/app/corpus/screenNetwork.ts',
    violation: "export { networkAvailable } from '@/lib/networkUtils';\n",
    clean: "export { useIsOffline } from '@/hooks/useIsOffline';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'convex/lib/corpus/layer.ts',
    violation: "export { thing } from '../../ingest/hints';\n",
    clean: "export { thing } from '../dates';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'convex/ingest/corpus/layer.ts',
    violation: "export { thing } from '../../scrapers/parse/sport80';\n",
    clean: "export { thing } from '../../lib/wchEditions';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'convex/views/corpus/layer.ts',
    violation: "export { thing } from '../../scrapers/lib/http';\n",
    clean: "export { thing } from '../../meetNames';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'convex/scrapers/lib/corpus/layer.ts',
    violation: "export { thing } from '../../parse/usamw';\n",
    clean: "export { thing } from '../recordClass';\n",
  },
  {
    rule: 'meetcal-layers/layer-order',
    file: 'convex/scrapers/lib/corpus/jobLayer.ts',
    violation: "export { thing } from '../../wsoRecords';\n",
    clean: "export { thing } from '../../../lib/names';\n",
  },
  {
    rule: 'convex/require-args-validator',
    file: 'convex/corpus/argsValidator.ts',
    violation: "import { mutation } from '../_generated/server';\nexport const f = mutation({ handler: async (ctx, args: { a: string }) => args.a });\n",
    clean: "import { v } from 'convex/values';\nimport { mutation } from '../_generated/server';\nexport const f = mutation({ args: { a: v.string() }, handler: async (ctx, args) => args.a });\n",
  },
  {
    rule: 'convex/no-filter-in-query',
    file: 'convex/corpus/filterInQuery.ts',
    violation: "declare const ctx: { db: { query(table: string): { filter(f: (q: unknown) => unknown): { first(): unknown } } } };\nexport const row = ctx.db.query('meets').filter(() => true).first();\n",
    clean: "declare const ctx: { db: { query(table: string): { take(n: number): unknown } } };\nexport const rows = ctx.db.query('meets').take(1);\n",
  },
  {
    rule: 'react-jsx-layout/jsx-max-props-per-line',
    file: 'src/components/corpus/Props.tsx',
    violation: 'declare const X: (props: Record<string, number>) => null;\nexport const y = <X a={1} b={2} c={3} d={4} />;\n',
    clean: 'declare const X: (props: Record<string, number>) => null;\nexport const y = (\n  <X\n    a={1}\n    b={2}\n    c={3}\n    d={4}\n  />\n);\n',
  },
  {
    rule: 'react-native/no-color-literals',
    file: 'src/components/corpus/Colors.tsx',
    violation: "import { StyleSheet } from 'react-native';\nexport const styles = StyleSheet.create({ box: { color: '#fff' } });\n",
    clean: "import { StyleSheet } from 'react-native';\nconst WHITE = '#fff';\nexport const styles = StyleSheet.create({ box: { color: WHITE } });\n",
  },
];

const FILE_ENDING = /((?:\.test)?\.[a-z]+)$/;

const probesOf = (entry: CorpusEntry, index: number): [LintProbe, LintProbe] => [
  { file: entry.file.replace(FILE_ENDING, `${index}$1`), source: entry.violation },
  { file: entry.file.replace(FILE_ENDING, `Clean${index}$1`), source: entry.clean },
];

const ruleFindings = (findings: readonly LintFinding[], file: string, rule: string) =>
  findings.filter((finding) => finding.file === file && finding.ruleId === rule);

describe('the lint rule corpus', () => {
  const pairs = CORPUS.map(probesOf);
  let findings: LintFinding[] = [];

  beforeAll(async () => {
    findings = await Effect.runPromise(lintProbes(pairs.flat()));
  }, LINT_TIMEOUT_MS);

  it('parses every probe', () => {
    expect(findings.filter((finding) => finding.ruleId === 'parse')).toEqual([]);
  });

  it.each(CORPUS.map((entry, index) => [entry.rule, entry.file, index] as const))(
    '%s reports its planted violation in %s and passes its clean twin',
    (rule, _file, index) => {
      const [violation, clean] = pairs[index]!;
      expect(ruleFindings(findings, violation.file, rule)).not.toEqual([]);
      expect(ruleFindings(findings, clean.file, rule)).toEqual([]);
    },
  );
});
