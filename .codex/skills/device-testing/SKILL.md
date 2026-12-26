---
name: device-testing
description: Run a MeetCal app change on the iOS simulators and Android emulators and show it. Use for any change that affects app behavior, before the full gate; for checking a mobile fix live; or when asked for app screenshots.
---

# Device Testing

A change that affects app behavior is done when it has run on a device and, for a UI change, its screenshots are in your chat reply. Run it as soon as it runs, before the GitHub checks, so the user can judge it early. Documentation-, tooling-, website- and CLI-only changes skip this; say so in the test plan.

## 1. Pick The Machine

The MacBook's iOS simulators come first: `ssh -o ConnectTimeout=5 maddisenmohnsen@macbook true`. When it answers, run everything there, Android included; never use this Linux machine's emulator. iOS-only code (`targets/`, `widget/`, `plugins/ios-app-intents/`, iPhone Duo layout) needs the MacBook; when it is unreachable, say in your reply and the pull request that iOS is untested, and the merge gate for running live stays failed until iOS runs.

T3 Code's device tools see only this machine's devices. iOS on the MacBook is driven with Maestro over SSH ([GOTCHAS.md](GOTCHAS.md#macbook-ios)).

## 2. Get The Code There

- **MacBook:** the checkout is `~/dev/meetcal-llc/meetcal`. Push from here (`git fetch` from GitHub fails in an SSH session there): `git push maddisenmohnsen@macbook:dev/meetcal-llc/meetcal <commit>:refs/heads/<branch> origin/master:refs/remotes/origin/master`. Add a worktree from that branch, never switch the main checkout's branch, run `mise run setup`, and copy `.env` and `.env.local` from the main checkout without reading them. A branch checked out in a Mac worktree cannot be pushed to, so for a follow-up push a temporary ref and `git reset --hard` to it. Remove the worktree, branch and pushed refs when you are done.

## 3. Run It

Every simulator, emulator and Metro port goes through [simgate](https://github.com/memohnsen/simgate) (AGENTS.md, [Simulator lock](../../../AGENTS.md#simulator-lock)). Atlas and t3code share it, so agents in every repository take turns.

- **JavaScript-only change:** reuse the installed dev client. `bun run start` claims a simulator that has a current build and opens the app on it against your Metro (`SIMGATE_DEVICE="<name>"` picks one). A native build (`bun run ios` / `bun run android`) is for native changes (`plugins/`, `targets/`, `widget/`, `app.config.js`, native dependencies) or a device with no MeetCal install, and never while another agent is building.
- Start Metro only through `bun run start` / `bun run ios` / `bun run android` / `mise run app:*`. Bare `expo start` or `expo run:*` skip the gate.
- When CPU, memory or matching devices are busy, simgate waits and retries. Use `simgate status` for active owners and ports. Never stop another session.
- Maestro runs through `bun run maestro:test` or `bun run maestro:test:flow <flow>`, which start their own E2E Metro; stop yours first (`docs/maestro.md`).

## 4. Cover The Form Factors

One iOS simulator is enough: whichever is free, with a screenshot of each changed screen. Add the iPhone Duo, folded and unfolded, only for layout and width changes, and shut down the ones you are not using. Fold and unfold the Duo yourself with agent-device's `fold open` and `fold closed`, run through the command `device_open` returns, in a T3 thread on the MacBook. The Duo build needs the iOS 27.1 SDK (`docs/iphone-duo.md`); built against an older SDK, the Duo letterboxes whatever the code does. Layout changes are judged at each width, never by orientation. Run Android only for Android-only code, on the MacBook's emulator.

## 5. Show It

Screenshot each changed screen and state and embed the images in your reply as Markdown images with absolute paths: `xcrun simctl io <udid> screenshot --display=<n> <file>` on the MacBook (copied back with `scp`). Drive the check yourself.

## 6. Stop

Stop your Metro the moment the screenshots are taken, by port or PID (`lsof -nP -iTCP:<port> -sTCP:LISTEN`), and revert any local-only workaround. The step is done when `simgate status` shows no slot held by your worktree.
