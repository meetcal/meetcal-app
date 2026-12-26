import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { attempt } from '../effects/script-error';

const IOS_HERMES_BUNDLE_BUDGET_BYTES = 10_300_000;

const PACKAGES_BANNED_FROM_THE_IOS_BUNDLE = [
  '@revenuecat/purchases-js',
  '@revenuecat/purchases-js-hybrid-mappings',
  'react-dom',
  '@sentry/replay',
  '@sentry-internal/replay',
] as const;

export type ExportedBundle = {
  bytes: number;
  sources: readonly string[];
};

export type BundleBudget = {
  maxBytes: number;
  bannedPackages: readonly string[];
  bannedEntryPoints: readonly RegExp[];
};

export const IOS_BUNDLE_BUDGET: BundleBudget = {
  maxBytes: IOS_HERMES_BUNDLE_BUDGET_BYTES,
  bannedPackages: PACKAGES_BANNED_FROM_THE_IOS_BUNDLE,
  bannedEntryPoints: [
    /\/node_modules\/date-fns\/index\.[cm]?js$/,
    /\/node_modules\/convex\/dist\/(?:cjs|esm)\/(?:browser|server)\/index\.js$/,
  ],
};

export function packageOfSource(source: string): string | null {
  const parts = source.split('/node_modules/');
  const inner = parts[parts.length - 1];
  if (parts.length < 2 || inner === undefined) return null;
  const [scopeOrName, name] = inner.split('/');
  if (scopeOrName === undefined || scopeOrName === '') return null;
  if (!scopeOrName.startsWith('@')) return scopeOrName;
  return name === undefined || name === '' ? null : `${scopeOrName}/${name}`;
}

export function bundleProblems(bundle: ExportedBundle, budget: BundleBudget): string[] {
  const problems: string[] = [];
  if (bundle.bytes > budget.maxBytes) {
    problems.push(`The iOS Hermes bundle is ${bundle.bytes} bytes, over its ${budget.maxBytes}-byte budget.`);
  }
  const banned = new Set(budget.bannedPackages);
  const found = new Map<string, number>();
  for (const source of bundle.sources) {
    const name = packageOfSource(source);
    if (name !== null && banned.has(name)) found.set(name, (found.get(name) ?? 0) + 1);
    if (budget.bannedEntryPoints.some((pattern) => pattern.test(source))) {
      problems.push(`The iOS bundle includes ${source}. Import only the modules the app uses.`);
    }
  }
  for (const [name, files] of found) {
    problems.push(`The iOS bundle includes ${name} (${files} ${files === 1 ? 'file' : 'files'}), which must stay out of it.`);
  }
  return problems;
}

export class ExportUnreadable extends Data.TaggedError('ExportUnreadable')<{ message: string }> {}

const parsedJson = (subject: string, text: string): Effect.Effect<unknown, ExportUnreadable> =>
  attempt((): unknown => JSON.parse(text)).pipe(
    Effect.mapError(({ message }) => new ExportUnreadable({ message: `${subject} is not JSON: ${message}` })),
  );

export const sourcesOfSourceMap = Effect.fnUntraced(function* (text: string) {
  const parsed = yield* parsedJson('The source map', text);
  if (typeof parsed !== 'object' || parsed === null || !('sources' in parsed)) {
    return yield* new ExportUnreadable({ message: 'The source map has no sources list.' });
  }
  const { sources } = parsed;
  if (!Array.isArray(sources) || sources.length === 0) return yield* new ExportUnreadable({ message: 'The source map lists no sources.' });
  const paths = sources.filter((source) => typeof source === 'string');
  if (paths.length < sources.length) {
    const index = sources.findIndex((source) => typeof source !== 'string');
    return yield* new ExportUnreadable({ message: `The source map's source ${index} is not a path.` });
  }
  return paths;
});

export const iosBundlePathOfMetadata = Effect.fnUntraced(function* (text: string) {
  const parsed = yield* parsedJson('The export metadata', text);
  const bundle =
    typeof parsed === 'object' &&
    parsed !== null &&
    'fileMetadata' in parsed &&
    typeof parsed.fileMetadata === 'object' &&
    parsed.fileMetadata !== null &&
    'ios' in parsed.fileMetadata &&
    typeof parsed.fileMetadata.ios === 'object' &&
    parsed.fileMetadata.ios !== null &&
    'bundle' in parsed.fileMetadata.ios
      ? parsed.fileMetadata.ios.bundle
      : undefined;
  if (typeof bundle !== 'string' || !bundle.endsWith('.hbc')) {
    return yield* new ExportUnreadable({ message: 'The export metadata names no iOS Hermes bundle.' });
  }
  return bundle;
});
