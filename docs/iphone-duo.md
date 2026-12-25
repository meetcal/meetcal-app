# iPhone Duo

MeetCal is built against the **iOS 27.1 SDK** so it gets full compatibility mode on the
iPhone Duo inner display. Apps built against an older SDK are letterboxed:

| Built against | Behaviour on the inner display |
|---|---|
| < iOS 27.0 SDK | Single narrow safe area on a black background |
| iOS 27.0 SDK | Most of the wide display, empty space at the edges |
| iOS 27.1 SDK | Full screen |

Apple stops accepting uploads built with an SDK older than iOS 27 in April 2027.

## Build requirements

- **Xcode 27.1 or later** (ships the iOS 27.1+ SDK and the iPhone Duo simulator).
  The MacBook's default toolchain, `/Applications/Xcode.app`, is Xcode 27.2 with the
  iOS 27.2 SDK, so a plain build is Duo-optimized:

  ```sh
  bun run ios --device "<iPhone Duo simulator UDID>"
  ```

  Verify the slice you got: the clang invocations should show
  `-target-sdk-version=27.2` (or 27.1) and `iPhoneSimulator27.2.sdk`; an SDK below
  27.1 letterboxes on the inner display.

- **EAS Build cannot do this yet.** The newest iOS image (`latest` →
  `macos-tahoe-26.5-xcode-26.6`) is Xcode 26.6, which is an iOS 26 SDK. A cloud
  build today produces a binary that runs in the *basic* letterboxed mode on Duo.
  Pin `eas.json` to the Xcode 27 image once Expo publishes one; until then, a
  Duo-optimized App Store build has to come from a local archive.

- **Archive with the production Convex URL in the environment.** Set
  `EXPO_PUBLIC_CONVEX_URL=https://disciplined-hare-790.convex.cloud` in the shell
  that runs prebuild and the archive, not just Xcode's GUI. The URL goes into the
  Info.plist and into the runtime fingerprint the build computes. Without it, the
  config falls back to `.env.local` (the dev deployment), so the binary queries the
  wrong backend and production OTAs (`bun run update:prod`) never match it. Before
  uploading, compare the `fingerprint` file in the archive's `EXUpdates.bundle`
  with `EXPO_PUBLIC_CONVEX_URL=https://disciplined-hare-790.convex.cloud bunx expo-updates fingerprint:generate --platform ios`.

## Layout rules

iOS 27 makes iPhone apps resizable and requires the scene-based lifecycle. `expo prebuild`
generates `ios/MeetCal/SceneDelegate.swift` and the `UIApplicationSceneManifest` entry
for us — nothing to hand-maintain, as long as `AppDelegate.swift` stays unmodified.

- Size, never orientation. `orientation: 'portrait'` in `app.config.js` is only honoured
  on the outer display; the inner display ignores supported interface orientations.
  Branch on width from `useWindowDimensions()`, not on portrait/landscape.
- `ios.requireFullScreen` stays unset (false). On iOS 27 it no longer opts out of
  resizing, and setting it would only cost us Split View.
- **Honour `insets.left` / `insets.right`, not just top and bottom.** The Duo
  reserves an 84pt band on one side (466pt window → 382pt of usable width) and
  puts the status items *and* the floating tab rail there. `useSafeAreaInsets()`
  already reports it; a screen that ignores it renders underneath. The band is
  device-level, so it applies to pushed screens with no tab bar too.

  Screens apply it at their outermost container via
  `useScreenHorizontalInsets()` (`src/hooks/useScreenInsets.ts`), which returns
  `{ paddingLeft, paddingRight }`. Inner padding then sits inside the safe band
  the way layout margins do on iOS.

  A modal opens above the screen, so it does not inherit that padding. Render
  `AppModal` (`src/components/ui/AppModal.tsx`), never React Native's `Modal`
  (a lint rule bans it elsewhere): its content is a function that receives the
  same `{ paddingLeft, paddingRight }`, which the modal's outermost container
  applies.

  An iOS `pageSheet` is narrower than the unfolded display and stops short of the
  band, so the window's insets would leave a gap inside it. `AppModal` measures a
  page sheet's own safe area with a nested `SafeAreaProvider`: its content gets the
  band's inset only where the sheet reaches the band.
  Every other modal covers the window, so `AppModal` gives it the window's insets, even
  while the offline banner has taken the top inset from the screens under it. `AppModal`
  also holds a `ToastHost`, because the app's own toast is drawn under an open modal.

- **Apply it once per subtree.** Chrome rendered *inside* a screen (for example
  `PageIndicator`) inherits the screen's padding and must not add it again, or it
  ends up off-centre. Chrome mounted in `src/app/_layout.tsx` above the screens
  (`Toast`, the banner in `OfflineFrame`) spans the whole window and does need it.

- **Anything that measures the window must use the usable width.**
  `usePaginatedSchedule` derives `pageWidth = windowWidth - insets.left - insets.right`
  and the schedule screen sizes its pages and `getItemLayout` from that. Paging off
  the raw window width snaps 466pt at a time through a 382pt viewport and lands
  between days. The hook also re-anchors on the current page whenever that width
  changes (fold, unfold, Split View); see `src/hooks/usePaginatedSchedule.test.tsx`.

- **The start list and a session's athletes split into two columns when there is room.**
  `useAthletePaneLayout()` (`src/hooks/useScreenInsets.ts`, policy in
  `src/lib/athlete-pane.ts`) shows the athlete pane from 700pt of usable width, so an
  unfolded Duo (951pt window, 867pt usable) splits and a folded or narrow-side one
  keeps a single column, as does a list with no athletes. The list ends at the middle
  of the window, up to 480pt, so the fold lands between the columns.
  `AthleteSplitView` keeps the list mounted through a fold and always sets its width:
  a column that switches from a width to `flex: 1` keeps the old width. The hook
  `useShownAthlete` decides whose results the pane shows.

- **Clamp anchored overlays to the safe area.** `FilterPillBar` positions its menu
  against `windowWidth - insets.right` rather than the raw window edge.

- **Header buttons must be native bar items.** iOS 27 relocates navigation,
  toolbar and tab bar controls into the shared vertical region on the side.
  It can only do that for real `UIBarButtonItem`s — a custom React view passed
  as `headerLeft`/`headerRight` stays pinned to the horizontal bar. Use
  expo-router's `unstable_headerLeftItems` / `unstable_headerRightItems`
  (iOS only; keep the React `headerRight` for Android). Native items cannot host
  a spinner, so express in-flight state with `disabled` instead.

- **The nav title needs a custom view.** iOS 27.1 leading-aligns the native title
  on Duo, and `headerTitleAlign` is documented as ignored on iOS. The home date
  renders through `HeaderDate` so it stays centred; verified that the native
  title lands at x=20 without it.

## Testing

The `iPhone Duo` simulator (iOS 27.1) exercises the folded, open, and rotated poses.
Fold/unfold from the simulator's device controls and confirm:

- the schedule pager stays on the same day,
- no content lands under the hinge or outside the safe area,
- filter menus anchored with `measureInWindow` still line up with their pill.
