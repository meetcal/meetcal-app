# Maestro E2E Tests

MeetCal uses Maestro for route-level mobile smoke coverage.

## Prerequisites

- Maestro CLI: `maestro --version`
- Java 17+
- An installed iOS or Android native build
- `bun run maestro:test` starts its own Metro with the E2E switch (`EXPO_PUBLIC_MAESTRO_E2E=1`) on its simgate slot's port, runs the flows on the simulator the session claimed, and stops it (`scripts/maestro-session.ts`). It is a simgate session for the whole run, so stop your own Metro first.

The E2E switch is dev-only. It skips onboarding/version modals and bypasses auth/subscription gates so route coverage does not require Clerk or RevenueCat credentials.

The server refuses premium reads without an access pass, which an E2E run does not have. The reads behind the screens in `01-competition-data.yaml` are therefore answered on the device from `src/lib/api/e2e-rows.ts`, one row per screen, through the same mappers, cache and tables as a real answer. The flow proves that those screens turn an answer into rows, not that the server sends one. `isMaestroE2E` is false outside `__DEV__`, so no release build uses these rows. An E2E run stores them in the app's offline cache like any answer; the next normal launch shows them until its first refresh. Other premium reads stay refused.

## Commands

```sh
bun run maestro:test
APP_ID=com.memohnsen.meetcal.dev bun run maestro:test
DEV_CLIENT_URL="exp+meetcal://expo-development-client/?url=http%3A%2F%2F<host>%3A<session port>" bun run maestro:test
bun run maestro:bootstrap
bun run maestro:test:flow .maestro/00-main-tabs.yaml
```

The default `APP_ID` is `com.memohnsen.meetcal`. `bun run maestro:test` waits until its Metro serves, then bootstraps the Expo development client with `xcrun simctl openurl` on the session's simulator (`SIMGATE_UDID`) and port (`SIMGATE_PORT`). The default `DEV_CLIENT_URL` matches the LAN URL printed by Expo on this machine, with the session's port; override it if Expo prints a different host, and keep the session's port (8081 in slot 1, 8082 in slot 2).

## Coverage Map

- `00-main-tabs.yaml`: schedule shell, meet selector modal, saved tab empty state, start-list search, info menu.
- `01-competition-data.yaml`: records, WSO records, adaptive records, national rankings, qualifying totals, A/B standards, international rankings, their filter bars, and at least one row in each table (`data-table-rows`; a table that is loading, failed or empty is `data-table-loading`, `data-table-error` or `data-table-empty`).
- `02-search-and-clubs.yaml`: all meet results search, Weightlifting Wrapped search, club list search, club meet list, and club results report route.
- `03-shared-and-settings.yaml`: offline data, profile/settings, sign-in, athlete results empty state, attempt estimator missing-param state, and partners screen.
- `04-start-list-search.yaml`: a search that leaves matching athletes in the start list, one that matches nobody, and clearing it. It reads the selected meet's real start list, so that meet needs a published one.

## Cold-Start Deep Links

`cold-start/cold-start-deep-link.yaml` kills the app, opens a `meetcal:///shared-screens/schedule-details` link (as a widget row or calendar event does) and checks that Back returns to the Schedule tab. A development client cold-started by a link shows its launcher instead of the app, so the flow is outside the default `.maestro` run; run it against a preview or release build:

```sh
maestro test -e APP_ID=com.memohnsen.meetcal .maestro/cold-start/cold-start-deep-link.yaml
```

## States Still Needing Seeded Test Data

- Full signed-in Clerk flows.
- RevenueCat purchase/restore behavior.
- Calendar permission write flows.
- Airplane-mode cached-data assertions.
- Specific athlete/session result assertions that depend on stable seeded API fixtures.
