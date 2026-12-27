---
name: device-testing
description: Run a MeetCal app change on Android, and on iOS for Apple code, and show it. Use for any change that affects app behavior, before the full gate; for checking a mobile fix live; or when asked for app screenshots.
---

# Device Testing

A change that affects app behavior is done when it has run on a device and, for a UI change, its screenshots are in your chat reply. Run it as soon as it runs, before the merge gate, so the user can judge it early. Documentation-, tooling-, website- and CLI-only changes skip this; say so in the test plan.

## 1. Pick The Platform And Host

Run the targeted Linux checks first (`bun run verify`); a device is for what they cannot show. Android verifies shared app behavior. Apple code (`targets/`, `plugins/ios-*`, `.ios.tsx` files, `Platform.OS === 'ios'` branches, widgets, Siri intents, iPhone Duo layout) needs iOS, and Android evidence never replaces it.

`scripts/gate/device-routes.json` lists each platform's hosts in order:

- **Android:** the self-hosted orb provider `macmini`, then the Amp runner `macmini-android`, then the MacBook's emulator.
- **iOS:** the MacBook, then an Amp Mac satellite (`mac_sidecar`) as the last resort, only for a required Apple check the MacBook cannot run. Record why it could not.

From an orb, `list_runners` shows which runners are connected, and `manage_amp` lists the orb providers (topic `orb_providers`, scope `personal`); from a shared machine, reach the MacBook with `ssh -o ConnectTimeout=5 maddisenmohnsen@macbook true`. The MacBook's own runner, `macbook-ios`, only checks the SDK and parses Swift (`sdk`, `swift-parse`): it opens no simulator or emulator, so its result is not a device run, and an orb cannot use the MacBook as a device host through it. When no host for a required platform answers, the check is outstanding: say so in your reply and the pull request, and the merge gate stays blocked until it runs.

iOS on the MacBook is driven with Maestro over SSH ([GOTCHAS.md](GOTCHAS.md#macbook-ios)).

## 2. Get The Code There

- **`macmini`, from an orb:** push the branch, then start a thread on that provider (`create_thread` with `orb_provider: macmini`) that checks out the pushed commit. A listed provider can still be locked: when `get_thread_status` says so, only the owner can authorize it on the Mac mini, so tell them, never try to unlock it, and use the next host. The same goes for an orb there with no working Android device.
- **`macmini-android`, from an orb:** push the branch, then start a thread on that runner (`list_runners` gives its id). Its one tool, `verify`, takes the full pushed commit id: submit `check: device`, then ask for `status` until it leaves `pending`, and quote the JSON. `gate:accept` does not read that JSON yet, so for the gate the run has to be on `macmini`, or on the MacBook from a shared machine that reaches it over SSH. Report Android as outstanding when neither can run it.
- **MacBook:** the checkout is `~/dev/meetcal-llc/meetcal`. From a shared machine, push to it (`git fetch` from GitHub fails in an SSH session there): `git push maddisenmohnsen@macbook:dev/meetcal-llc/meetcal <commit>:refs/heads/<branch> origin/master:refs/remotes/origin/master`. Add a worktree from that branch, never switch the main checkout's branch, run `mise run setup`, and copy `.env` and `.env.local` from the main checkout without reading them. A branch checked out in a Mac worktree cannot be pushed to, so for a follow-up push a temporary ref and `git reset --hard` to it. Remove the worktree, branch and pushed refs when you are done.

## 3. Run It

Every simulator, emulator and Metro port goes through [simgate](https://github.com/memohnsen/simgate) (AGENTS.md, [Simulator lock](../../../AGENTS.md#simulator-lock)). Atlas and t3code share it, so agents in every repository take turns.

- **Android:** `bun run android` claims an emulator, builds and opens the app. Every other script here (`start`, `dev`, `ios`, `maestro:test`) runs an iOS simulator, so its result is never Android evidence.
- **iOS, JavaScript-only change:** reuse the installed dev client. `bun run start` claims a simulator that has a current build and opens the app on it against your Metro (`SIMGATE_DEVICE="<name>"` picks one). A native build (`bun run ios` / `bun run android`) is for native changes (`plugins/`, `targets/`, `widget/`, `app.config.js`, native dependencies) or a device with no MeetCal install, and never while another agent is building.
- Start Metro only through `bun run start` / `bun run ios` / `bun run android` / `mise run app:*`. Bare `expo start` or `expo run:*` skip the gate.
- When CPU, memory or matching devices are busy, simgate waits and retries. Use `simgate status` for active owners and ports. Never stop another session.
- Maestro on iOS runs through `bun run maestro:test` or `bun run maestro:test:flow <flow>`, which start their own E2E Metro; stop yours first (`docs/maestro.md`).
- For the merge gate, run the device command through `mise run gate:device` on the host, naming the platform the command really ran on, and take the record back with `mise run gate:accept` ([docs/testing.md](../../../docs/testing.md#merge-gate)).

## 4. Cover The Form Factors

One device per required platform is enough, with a screenshot of each changed screen. For iPhone Duo layout and width changes, run the iPhone Duo folded and unfolded, and shut down the ones you are not using. Fold and unfold the Duo yourself with agent-device's `fold open` and `fold closed`, run through the command `device_open` returns, in a T3 thread on the MacBook. The Duo build needs the iOS 27.1 SDK (`docs/iphone-duo.md`); built against an older SDK, the Duo letterboxes whatever the code does. Layout changes are judged at each width, never by orientation.

## 5. Show It

Screenshot each changed screen and state and embed the images in your reply as Markdown images with absolute paths: `xcrun simctl io <udid> screenshot --display=<n> <file>` on the MacBook, or `adb -s <serial> exec-out screencap -p > <file>` for Android (copied back with `scp`). Drive the check yourself.

## 6. Stop

Stop your Metro the moment the screenshots are taken, by port or PID (`lsof -nP -iTCP:<port> -sTCP:LISTEN`), and revert any local-only workaround. The step is done when `simgate status` shows no slot held by your worktree.
