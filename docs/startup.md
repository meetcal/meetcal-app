# Cold start

What happens between the JS bundle starting and the Schedule tab showing the selected meet's sessions, and how to measure it.

## The path

1. `src/app/_layout.tsx` module scope: `lib/startup-timing.ts` is imported first and its clock starts (0 ms in every mark below). `lib/networkUtils.ts` configures NetInfo as it is imported, before it adds the first listener: configuring it later drops every listener added so far. Sentry, RevenueCat (`Purchases.configure`, which returns nothing) and OneSignal are set up synchronously here, before any component runs, because providers below call them from effects and child effects run before a parent's. Right after `OneSignal.initialize`, and again after every `OneSignal.login` and `OneSignal.logout`, the app tags the current OneSignal user `app_meetcal=true` (`utils/oneSignalAppTag.ts`). Atlas shares this OneSignal app and Clerk instance and tags its users `app_atlas`, `atlas_coach` and `atlas_athlete` from its own backend, so emails can target either app's users; neither app ever removes the other's tags (Atlas's docs/email-audiences.md). The splash cap is armed here too (see below).
2. The root renders on its first pass. Nothing gates it: no font load, no awaited SDK setup.
3. `SelectedMeetProvider` reads the meets list through `meetsListResource` (`lib/database/meets-list-resource.ts`): the stored copy first, then `/meets`. `useLaunchMeet` (`hooks/useLaunchMeet.ts`) reads `@selected_meet` and `@selected_meet_details` beside it and opens a meet from the first list it is given. With no stored list that is the network's answer, or an empty list when the request fails; a stored meet the list does not have is looked up by name. With no stored list that lookup starts beside the list request, so a connection that hangs costs one round of timeouts: a stored meet that is not over opens as soon as the lookup answers, or from its stored details as soon as the lookup fails, since the list could not change that choice. One that is over, or that the server no longer has, waits for the list, which has the meet to open instead. It cannot refresh the list. A fresh list that arrives later updates the shown meet's details; the meet is looked up by name only when the launch opened it from the stored list and the fresh one no longer has it. As soon as the stored meet's name is read, both of its schedule reads start: the offline copy (`primeScheduleCache` in `lib/database/schedule-resource.ts`), so the Schedule tab's first cache read finds it ready instead of starting a second disk read after the meets list has painted, and the network read (`primeScheduleFetch`, a `scheduleResource` revalidation), so on a fresh install or a cold cache the schedule request goes out with the meets list and the by-name lookup instead of after them. The tab's own revalidation joins that request while it is in flight, and so does the warm-up's `scheduleResource.revalidate`, so a launch sends one schedule request. A primed read is used only while no write to that meet was queued or landed since it started (`getMeetWriteGeneration`), and for at most `SCHEDULE_PRIME_TTL_MS`. A network answer published meanwhile still wins in `useMutableResource`.
4. `meetWarmed` starts the chosen meet’s schedule request at once. Its roster (`meets:athletesSessions`, about 0.5 MB, plus `meetAthletesSaved`) waits for the first screen plus `ROSTER_PREFETCH_AFTER_FIRST_SCREEN_MS`, and never longer than `ROSTER_PREFETCH_MAX_DEFER_MS` (`lib/database/meet-manager.ts`). A forced sync releases it at once. Callers share the running Effect for the meet. Closing one screen leaves it running for other readers. A roster the Start List stored meanwhile is not downloaded again, and one cleared meanwhile (Clear Cache, a delete) is not written back. The roster is read with the tag stored next to it (`meetAthletesTag`, tied to the bundle that stored it and gone with the meet's data), so an unchanged roster costs a bodiless answer instead of the whole roster; the Start List revalidates the same way. A roster that did change replaces the stored one whole, so a lifter the server no longer lists in a session loses it here and in the per-session offline copies. A meet saved for offline use keeps its schedule and roster in one record (`lib/database/meet-package-store.ts`), so its warm-up reads both and replaces them only together, when their session times agree (`packagePairRefreshed` in `lib/database/meet-package-pair.ts`). A meet the user picks is never deferred.
5. API requests send the server clock sample alongside, and do not wait for it (`requested` in `lib/api/meetcal-api.ts`; the sampler is `lib/api/server-clock.ts`). Until it lands, `getTrustedNow()` is null; callers already skip or fall back. Decisions that can delete or forget something wait for it, bounded by `SERVER_CLOCK_DECISION_GRACE_MS` (`awaitServerClock`): the expiry sweep that follows every settled meets refresh (`expiredDownloadsCleared`), Clear Cache's choice of which ended downloads not to bring back, and whether a stored meet that left the list is over (which forgets the selection). For that last one only the forgetting waits: the by-name lookup (`meetForLaunch` in `hooks/useLaunchMeet.ts`) opens the meet as soon as it answers when the clock at hand says the meet is not over, and waits for a sample only when that clock says it is. Choosing which listed meet to open on a cold cache only picks a screen and reads whichever clock is there (`launchNow`).

6. `useAgeRules` (`hooks/useAgeRules.ts`) reads the store's last answer about the user's age from the device. Where a law applies and no recent answer is held, it asks the store `SPLASH_HOLD_MAX_MS` after it starts, once the splash is down. No screen waits for it. PostHog's requests, the push permission prompt and the marketing email do, until the store has answered, refused or failed (`deviceAgeAwaited` in `lib/known-age.ts`; [backend.md](backend.md#age-groups)).

The Schedule tab mounts before a meet is chosen. `useMutableResource` reports `isInitialLoading` on the render where its params first arrive (before its load effect has run); without that the tab read "loaded, no days" for one frame and drew "No Schedule Yet", and the splash came down on it.

## The splash

`lib/startup-splash.ts` holds the native splash until the first screen has settled, so a warm start goes from the splash straight to the schedule, without the "Loading meets..." and "Loading schedule..." skeletons. It hides on the first of:

| Reason (`splash_hide_reason`) | When |
|---|---|
| `screen` | The Schedule tab settled: its day list laid out (first `onLayout`), or it shows no meet, an empty schedule, a load error, or the onboarding tour (`scheduleScreenOutcome` in `lib/startup-timing.ts`). While the stored meet is being looked up by name (`isResolvingStoredMeet`), "no meet" is not settled yet. |
| `other-route` | The visible route is not the Schedule tab (a deep link, sign-in, another tab). Judged from expo-router's segments by `SplashRouteReporter` (`components/navigation/`), a leaf of the root layout: every tab's screen is an `index` in its group, so the pathname is "/" for all four. |
| `overlay` | The update prompt (`UpdateNotification`) wants to show. |
| `cap` | `SPLASH_HOLD_MAX_MS` (1500 ms) after JS start. A fresh install or a cold cache then shows the skeletons as before. |

The cap's timer is armed at module scope, outside React, so a render that throws or a load that hangs cannot keep the splash up. Only the process's first screen counts; later screens never touch the splash.

## The `startup_timing` event

One PostHog event per process, sent once the splash is down and the first screen has settled, or after `STARTUP_TIMING_MAX_WAIT_MS` (30 s) with whatever was collected (`complete: false`). A launch the OS kills before then sends nothing. A build without a PostHog key sends nothing; development builds log it as `[perf] startup timing`.

| Property | Meaning |
|---|---|
| `splash_hidden_ms` | Splash asked to hide. |
| `meets_cached_ms` | Cached meets list handed to the screens (null on a cold cache). |
| `schedule_cached_ms` | Schedule tab rendered its day list from the offline copy. |
| `schedule_content_ms` | Day list laid out (first `onLayout`), from cache or network. |
| `first_screen_ms` | First settled screen, whatever it was. |
| `outcome` | `schedule`, `empty-schedule`, `no-meet`, `error` (the meets list or the schedule could not be loaded), `onboarding`, `other-route` (opened on a deep link or sign-in), or null if none settled in 30 s. |
| `complete` | Splash hidden and first screen settled before the event went out. |
| `splash_hide_reason` | See the table above. |
| `meets_cache_hit`, `schedule_cache_hit` | Whether each came from disk. |
| `needed_meet_lookup` | The stored meet was not in the cached list and had to be looked up by name first. |
| `native_tabs` | iOS 26+ `NativeTabs` (`lib/tab-bar-layout.ts`). |
| `platform` | `ios` or `android`. |
| `update_launch` | Running a downloaded OTA update rather than the embedded bundle. |
| `app_state_at_start`, `backgrounded` | Filter out background launches and launches put in the background before they settled. |
| `device_model` | `expo-device`'s model id (`iPhone12,8`), or its model name where there is no id (Android). |
| `device_memory_mb` | The device's total memory in MB (`expo-device`'s `totalMemory`). |
| `network_type` | NetInfo's connection when the launch started: `wifi`, `cellular-4g` (`cellular` with no generation reported), `none`, `unknown` or NetInfo's other types. |
| `reported_at_ms` | When the event was built. |

All times are ms since `_layout.tsx` started evaluating; native launch and bundle load come before 0 and are not included.

To read it: in PostHog, build a trend on `startup_timing` with `complete = true`, `app_state_at_start = active` and `backgrounded` not `true`, and chart the median and p90 of `schedule_content_ms` (time to the schedule) and `splash_hidden_ms`, broken down by `platform`, `schedule_cache_hit` and `native_tabs`. Compare `splash_hide_reason` shares: a high `cap` share on warm starts (`schedule_cache_hit = true`) means the cache read is slower than the hold; `needed_meet_lookup = true` launches wait on the network before a meet can show. Break `schedule_content_ms` down by `network_type`, and filter on `device_memory_mb` to see the oldest phones (3 GB and under).

## The `screen_timing` event

One PostHog event per sampled screen visit: a visit is sampled with probability `SCREEN_TIMING_SAMPLE_RATE` (10 %) when the screen mounts (`lib/screen-timing.ts`). It is sent once the screen's data arrives from the network, when its load fails, or, with `complete: false`, when the user leaves first. The reference screens report through `useMutableResource`'s `screen` option; Athlete Results through `useScreenTiming`. Development builds log it as `[perf] screen timing`.

| Property | Meaning |
|---|---|
| `screen` | The route, as `comp-data/` names it (`records`, `wso-records`, `club-results/clubs-list`, `athlete-results`). |
| `time_to_first_content_ms` | Mount to the first rows on screen, cached or fresh. |
| `time_to_data_ms` | Mount to the network's answer; null if it never came. |
| `round_trips` | API requests the app sent between the mount and the answer (every request, so a background read in that window counts too). |
| `cache_hit` | The first rows came from the offline copy. |
| `failed` | The load failed with nothing on screen. |
| `complete` | The answer arrived, or the load failed, before the user left. |
| `platform`, `device_model`, `device_memory_mb`, `network_type` | As on `startup_timing`, read when the event is sent. |

To read it: chart the median and p90 of `time_to_data_ms` by `screen`, broken down by `network_type`, with `cache_hit = false` for first visits. A screen whose `round_trips` sits at 2 or more on first visits chains its requests.

## Network policy

Connection checks share one NetInfo refresh. An event releases waiting callers, and each observation is reused for up to three seconds. Returning to the foreground discards that observation and starts a fresh native check. If the refresh fails or takes longer than three seconds, ordinary requests use the last observation or try the server when none exists. After a disconnect, automatic retries wait for a definite online report. A pending reachability check leaves that retry available.

NetInfo can first update the old interface's reachability, then send the complete refresh result to listeners and return that same object to callers. During a refresh the app uses the last report from that synchronous group. When a newer event or foreground check has overtaken the refresh, the app waits one event-loop turn to distinguish a new event from an older result. It ignores the old result and asks once for a fresh sample if NetInfo shared the older response with a new check. A stuck refresh can have only one queued native request. NetInfo's first subscription also starts its own reads. If two reports in the first three seconds disagree about whether the phone has a connection, or one confirms the internet and the other rules it out, the app requests one more sample after the pending refresh settles within that window.

NetInfo can report a previous success while it checks the current connection. Clearing downloads and automatically refreshing the cached sign-in require both a reachable interface and a successful public `system:ping` query to MeetCal. Clear Cache checks after reading the download list, immediately before deletion. Completing sign-in on the Clerk screen updates the cache directly. The shared probe waits up to three seconds and reuses a success for three seconds at most. A positive ping waits for any pending native reports so a simultaneous disconnect takes precedence. Losing reachability or returning to the foreground cancels an outstanding probe and discards any success. Ordinary requests never wait for this probe.

When Clerk has loaded with no user and connectivity is unknown, saved sessions remain readable. Once MeetCal confirms connectivity, saved sessions and guarded screens both record the sign-out, whichever opens first. Edits wait for a verified account or an explicit offline observation. Returning to the foreground or failing a refresh suspends offline editing until the check resolves. Before an offline edit or upload step, the app checks the latest network report even if React has yet to render that change. Trying a guarded action again while connectivity is uncertain retries the check. A successful probe wakes all waiting screens, even when the device stays on the same network.

The guard, saved sessions, sign-in route and access-pass lookup share a keychain read. If SecureStore becomes temporarily unavailable, a mounted screen can keep displaying the hint it already read while the hint remains within its seven-day lifetime and no account write or clear has intervened. That fallback never permits an edit or upload. A missing, invalid or expired hint clears the previous display and lets the next verification restore it immediately. Otherwise, the app writes the same account at most once per day and shares its original timestamp with every waiting screen. Expiry also withdraws a pass restored from the hint while Clerk is loading. Retrying a guarded action checks the keychain again. A successful read updates the waiting screens even if the connection never changes. A locked keychain on one screen also suspends offline editing on the other screens.

An explicit sign-out revokes the hint on mounted screens before the keychain finishes clearing. If a signed-out write fails, the app tries again on return to the foreground or when a guard mounts, unless a new sign-in has taken its place. A failed account replacement blocks the previous account for the rest of the process or until a new decision is saved. Saved sessions can clear the widget and cancel reminders even after an offline restart with a current signed-out hint. Expiry alone leaves reminders in place until the account is known. Even if cleanup fails, expiry never writes a signed-out hint. The Watch and reminders remember the previous owner through that gap and clear the previous account’s data when a different account appears, even if its sessions cannot load.

Submit a Meet keeps a cached user's draft and file choices while a check is pending and when Clerk confirms the same account. Switching accounts starts an empty form. Send Meet checks the account before requesting a Clerk token, matches the returned token to the draft's owner and checks again before each upload URL, file transfer and final submission.

Every request times out only when nothing has arrived for `REQUEST_INACTIVITY_TIMEOUT_MS` (10 s): headers, upload progress and every downloaded chunk reset the timer (`lib/api/progress-fetch.ts`, `lib/api/network-policy.ts`), so a large download on a slow link keeps going while bytes arrive. Queries retry a network failure, a timeout or a busy answer (408, 429, 502-504) up to `READ_MAX_ATTEMPTS` (3) times, `READ_RETRY_BASE_DELAY_MS` doubling to `READ_RETRY_MAX_DELAY_MS`, jittered, and fail at once while NetInfo says the device is offline; writes never retry (the outbox does). `useMutableResource` and `useRetryOnReconnect` ask again when the connection comes back. A screen with nothing to show says Waiting for Connection after `WAITING_FOR_CONNECTION_AFTER_MS` (3 s) (`LoadingLabel`, `useWaitingForConnection`); its error and Try Again appear once the retries are spent or the device is offline.
