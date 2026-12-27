# Apple Watch

The watch app shows the sessions saved for the meet selected on the iPhone, that meet's schedule, and each session's athletes, free for everyone. It ships inside the iPhone app and needs it. Everything it shows is public data or comes from the iPhone, so it never signs in, holds no token and makes no premium read.

## The Parts

| Part | Where |
|---|---|
| Watch app (SwiftUI, watchOS 11) | `targets/MeetCalWatch/` |
| Watch face complication (WidgetKit) | `targets/MeetCalComplications/` |
| What the watch stores and the rules for it (saved sessions, waiting changes, countdown) | `targets/MeetCalWatch/Shared/WatchSyncModels.swift` |
| iPhone side of the connection | `plugins/ios-watch-sync/`, reached from JavaScript through `src/utils/watchBridge.ts` |
| What the iPhone sends and applies | `src/components/navigation/WatchSync.tsx`, `src/hooks/useWatchSync.ts`, `src/lib/watch-snapshot.ts`, `src/lib/watch-changes.ts` |
| The messages' fields | `src/utils/watchContract.ts` |

The watch compiles the same Swift files as the home screen widget and Siri: the row model and platform colors in `targets/SavedWidget/`, and the Convex client and schedule grouping in `plugins/ios-app-intents/`. `plugins/withWatchTargets.js` adds those files to the watch targets by reference, so there is no copy to keep in step. The widgets draw the color the app sends with each saved session (`platformColor`). Siri, the watch and an iPhone widget row saved by an older version read the table in `targets/SavedWidget/MeetCalPlatforms.swift`, and an Android row without a color stays neutral. A Swift file shared with the watch goes in its `SHARED_SOURCES`.

That plugin also creates the complication's target itself. A complication has to be embedded in the watch app, so its target must be made after the watch app's, and `@bacons/apple-targets` makes targets in the order the disk lists them. Prebuild fails if the complication ends up anywhere else.

## Sync

Both devices use `updateApplicationContext`. The latest message replaces any earlier one that is still waiting for delivery.

When the user signs out or switches accounts, the phone sends a snapshot with no saved sessions immediately, even while meet details are loading. A pending sign-in check alone leaves the previous snapshot in place.

- **iPhone to watch:** the signed-in user, the selected meet and its time zone, every saved session for that meet, using the same timing fields as the widget and independent of its 100-row display limit, and the ids of the watch's changes that have been handled. A snapshot older than the one the watch holds is ignored, unless the one it holds is dated in the future (the iPhone's clock was set ahead and then corrected). The same message also goes as a complication update, so the watch face can change without opening the watch app; `isComplicationEnabled` is not consulted, because it can be false for a WidgetKit complication that is on the face (it always is in the simulator). The watch also asks for a background refresh every 30 minutes, which collects whatever is still waiting.
- **Watch to iPhone.** The Watch keeps every pending save and removal. It sends up to 100 at a time, putting a new toggle first. After a successful send it moves the transmitted batch to the back and saves that order across restarts. A session waiting for a schedule cannot block the next batch. A second edit replaces the pending change for that session. The Watch removes a change when the iPhone acknowledges its exact ID or the signed-in account changes.

React Native starts with the app's screen, so a change waits until MeetCal next runs on the iPhone. It then goes through the same save and remove as a tap in the app, with the session's details read from the schedule. If a session was changed on both, the later change wins: `src/lib/session-edit-times.ts` records when the iPhone last changed each session. A change waits for the next attempt while the schedule cannot be read.

## Offline

Saved sessions come from the last snapshot. The schedule and athletes are read from Convex over the watch's own connection; the last answers for the selected meet are kept, and shown with a note when a read fails.

## Building

`bun run ios` builds the watch app with the iPhone app. It is native code, so a change to it needs a new App Store build, never an OTA.

To run it, pair a watch simulator with an iPhone simulator, build for that iPhone (`SIMGATE_DEVICE=<udid> bun run ios`), then install the watch app from the built `MeetCal.app`:

```sh
xcrun simctl pair <watch udid> <iphone udid>
xcrun simctl install <watch udid> <path to MeetCal.app>/Watch/MeetCalWatch.app
```

A store build signs two more bundle ids, `com.memohnsen.meetcal.watchkitapp` and `com.memohnsen.meetcal.watchkitapp.complications`, both in the app group `group.com.memohnsen.meetcal`.
